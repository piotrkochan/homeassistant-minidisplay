import { decodeGIF, renderGIFFrameSequence } from "@sindresorhus/gifkit";

type BrowserImageDecoder = {
  tracks: {
    ready: Promise<void>;
    selectedTrack?: { frameCount: number };
  };
  decode(options: { frameIndex: number; completeFramesOnly: boolean }): Promise<{
    image: CanvasImageSource & {
      displayWidth: number;
      displayHeight: number;
      duration?: number | null;
      close(): void;
    };
  }>;
  close(): void;
};

type BrowserImageDecoderConstructor = {
  new (options: { data: ArrayBuffer; type: string }): BrowserImageDecoder;
  isTypeSupported?(type: string): Promise<boolean>;
};

type GifFrame = { image: CanvasImageSource; durationMs: number };

export type GifFrameSource = {
  width: number;
  height: number;
  frameCount: number;
  frames(stride: number): AsyncIterable<GifFrame>;
  close?(): void;
};

const maximumFallbackInputBytes = 32 * 1024 * 1024;
const maximumFallbackScreenPixels = 4096 * 4096;
const maximumFallbackRenderPixels = 100_000_000;

// Bound the work before gifkit expands the GIF's compressed image blocks.
const validateFallbackSize = (bytes: Uint8Array) => {
  if (bytes.length < 13) throw new Error("Invalid GIF");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const screenPixels = view.getUint16(6, true) * view.getUint16(8, true);
  if (!screenPixels || screenPixels > maximumFallbackScreenPixels)
    throw new Error("GIF is too large to decode in this browser");

  let offset = 13;
  const skip = (count: number) => {
    offset += count;
    if (offset > bytes.length) throw new Error("Invalid GIF");
  };
  const readByte = () => {
    const value = bytes[offset];
    skip(1);
    return value;
  };
  const colorTableBytes = (flags: number) =>
    flags & 0x80 ? 3 * (1 << ((flags & 7) + 1)) : 0;
  const skipSubBlocks = () => {
    for (let size = readByte(); size; size = readByte()) skip(size);
  };

  skip(colorTableBytes(bytes[10]));
  let frameCount = 0;
  while (offset < bytes.length) {
    const block = readByte();
    if (block === 0x3b) return;
    if (block === 0x21) {
      skip(1);
      skipSubBlocks();
      continue;
    }
    if (block !== 0x2c) throw new Error("Invalid GIF");
    if (++frameCount * screenPixels > maximumFallbackRenderPixels)
      throw new Error("GIF is too complex to decode in this browser");
    skip(8);
    skip(colorTableBytes(readByte()));
    skip(1);
    skipSubBlocks();
  }
  throw new Error("Invalid GIF");
};

const openNativeGif = async (
  file: File,
  ImageDecoder: BrowserImageDecoderConstructor,
): Promise<GifFrameSource> => {
  const decoder = new ImageDecoder({
    data: await file.arrayBuffer(),
    type: "image/gif",
  });
  try {
    await decoder.tracks.ready;
    const frameCount = decoder.tracks.selectedTrack?.frameCount ?? 0;
    if (!frameCount) throw new Error("GIF does not contain an image");
    const { image } = await decoder.decode({
      frameIndex: 0,
      completeFramesOnly: true,
    });
    const width = image.displayWidth;
    const height = image.displayHeight;
    image.close();
    return {
      width,
      height,
      frameCount,
      async *frames(stride) {
        for (let index = 0; index < frameCount; index += stride) {
          const { image } = await decoder.decode({
            frameIndex: index,
            completeFramesOnly: true,
          });
          try {
            yield { image, durationMs: (image.duration ?? 100000) / 1000 };
          } finally {
            image.close();
          }
        }
      },
      close: () => decoder.close(),
    };
  } catch (error) {
    decoder.close();
    throw error;
  }
};

const openFallbackGif = async (file: File): Promise<GifFrameSource> => {
  if (file.size > maximumFallbackInputBytes)
    throw new Error("GIF is too large to decode in this browser");
  const bytes = new Uint8Array(await file.arrayBuffer());
  validateFallbackSize(bytes);
  const gif = decodeGIF(bytes, { strict: false });
  const frameCount = gif.imageBlocks?.length ?? 0;
  if (!frameCount) throw new Error("GIF does not contain an image");
  const { width, height } = gif;
  return {
    width,
    height,
    frameCount,
    async *frames(stride) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) throw new Error("This browser cannot optimize images");
      const imageData = context.createImageData(width, height);
      for (const frame of renderGIFFrameSequence(gif, {
        background: "transparent",
        strict: false,
        repeat: false,
      })) {
        if (frame.index % stride !== 0) continue;
        imageData.data.set(frame.pixels);
        context.putImageData(imageData, 0, 0);
        yield { image: canvas, durationMs: frame.delay * 1000 };
      }
    },
  };
};

export const openGif = async (file: File): Promise<GifFrameSource> => {
  const ImageDecoder = (
    globalThis as typeof globalThis & {
      ImageDecoder?: BrowserImageDecoderConstructor;
    }
  ).ImageDecoder;
  if (ImageDecoder && (await ImageDecoder.isTypeSupported?.("image/gif") ?? true))
    return openNativeGif(file, ImageDecoder);
  return openFallbackGif(file);
};
