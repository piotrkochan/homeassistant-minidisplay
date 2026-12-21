const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const gif = Buffer.from(
  "R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQBFAABACwAAAAAAgACAIEAAP8AAAAAAAAAAAAIBgABCAQQEAA7",
  "base64",
);

// Partial frames with transparency, restore-previous and restore-background.
const partialGif = Buffer.from(
  "R0lGODlhBAADAIEAAAAAAP8AAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQFCgAAACwAAAAABAADAAAICQADBABAsKDBgAAh+QQNFAAAACwCAAEAAQABAIEAAAD/AAAA/wAAAAAIBAAFBAQAIfkECR4AAAAsAgABAAIAAgCBAAAA/wAAAAD/AAAACAYAAQgUEBAAIfkEBSgAAAAsAAAAAAIAAwCBAAAA/wAA////AAAACAkAAQQAAEAAgIAAOw==",
  "base64",
);
const staticGif = Buffer.from(
  "R0lGODdhAgABAIEAAP8AAAAAAAAAAAAAACwAAAAAAgABAAAIBQABAAgIADs=",
  "base64",
);
const backgroundGif = Buffer.from(
  "R0lGODlhBAADAJEAAP8AAAD/AAAA/////yH5BAgKAAAALAEAAQABAAEAAAICTAEAIfkEBBQAAAAsAgABAAEAAQAAAgJUAQA7",
  "base64",
);

const largeGif = async () => {
  const { encodeGIF } = await import("@sindresorhus/gifkit");
  const width = 240;
  const height = 240;
  const globalColorTable = Uint8Array.from({ length: 768 }, (_, i) =>
    (Math.floor(i / 3) * [1, 13, 61][i % 3]) & 255,
  );
  let seed = 12345;
  const blocks = Array.from({ length: 8 }, () => ({
    type: "image",
    width,
    height,
    pixels: Uint8Array.from({ length: width * height }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed >>> 24;
    }),
    graphicControlExtension: { delay: 0.1 },
  }));
  return Buffer.from(encodeGIF({ width, height, globalColorTable, blocks }));
};

const uploadGif = async (page, buffer) => {
  await page.evaluate(() => {
    delete window.asset;
    delete window.upload;
  });
  await page.locator('mini-display-image-field input[type="file"]').setInputFiles({
    name: "test.gif", mimeType: "image/gif", buffer,
  });
  await page.waitForFunction(() => window.asset !== undefined);
  return page.evaluate(() => ({ asset: window.asset, upload: window.upload }));
};

const openPanel = async (browser, bundle, origin, secure) => {
  const page = await browser.newPage();
  await page.route(`${origin}/**`, async (route) => {
    const script = route.request().url().endsWith("/panel.js");
    await route.fulfill({
      contentType: script ? "text/javascript" : "text/html",
      body: script ? bundle : '<script type="module" src="/panel.js"></script>',
    });
  });
  await page.goto(origin);
  assert.equal(await page.evaluate(() => isSecureContext), secure);
  assert.equal(await page.evaluate(() => typeof ImageDecoder !== "undefined"), secure);
  await page.evaluate(async () => {
    await customElements.whenDefined("mini-display-image-field");
    const field = document.createElement("mini-display-image-field");
    field.displayId = "display";
    field.hass = {
      callWS: async (request) => {
        window.upload = request;
      },
    };
    field.addEventListener("asset-uploaded", (event) => {
      window.asset = event.detail;
    });
    document.body.append(field);
    await field.updateComplete;
  });
  return page;
};

(async () => {
  const bundle = fs.readFileSync(
    path.resolve(
      __dirname,
      "../../../custom_components/mini_display/frontend/mini-display-panel.js",
    ),
  );
  const browser = await chromium.launch({ headless: true });
  try {
    const secure = await openPanel(browser, bundle, "http://127.0.0.1:8123", true);
    const insecure = await openPanel(browser, bundle, "http://mini-display.test", false);

    for (const [file, width, height, frameCount, durationMs] of [
      [gif, 2, 2, 2, 300],
      [partialGif, 4, 3, 4, 1000],
      [backgroundGif, 4, 3, 2, 300],
      [staticGif, 2, 1, 1, 0],
    ]) {
      const native = await uploadGif(secure, file);
      const fallback = await uploadGif(insecure, file);
      for (const result of [native, fallback]) {
        assert.equal(result.asset.animated, frameCount > 1);
        assert.equal(result.asset.frameCount, frameCount);
        assert.equal(result.asset.durationMs, durationMs);
        assert.equal(result.asset.width, width);
        assert.equal(result.asset.height, height);
        assert.equal(result.upload.type, "mini_display/asset/upload");
        assert.equal(
          Buffer.from(result.upload.data, "base64").subarray(0, 4).toString(),
          frameCount > 1 ? "MDA2" : "MDI2",
        );
      }
      assert.equal(fallback.upload.data, native.upload.data);
      assert.equal(fallback.asset.id, native.asset.id);
    }

    const large = await largeGif();
    for (const page of [secure, insecure]) {
      const { asset } = await uploadGif(page, large);
      assert.equal(asset.frameCount, 8);
      assert.equal(asset.durationMs, 800);
      assert.ok(asset.width < 240 && asset.height < 240);
      assert.ok(asset.bytes <= 768 * 1024);
    }

    await insecure.evaluate(() => { delete window.upload; });
    const oversized = Buffer.from(gif);
    oversized.writeUInt16LE(65535, 6);
    oversized.writeUInt16LE(65535, 8);
    const tooComplex = Buffer.from(large);
    tooComplex.writeUInt16LE(4096, 6);
    tooComplex.writeUInt16LE(4096, 8);
    for (const [buffer, error] of [
      [oversized, "GIF is too large"],
      [tooComplex, "GIF is too complex"],
    ]) {
      await insecure.locator('mini-display-image-field input[type="file"]').setInputFiles({
        name: "oversized.gif", mimeType: "image/gif", buffer,
      });
      await insecure.getByRole("alert").filter({ hasText: error }).waitFor();
      assert.equal(await insecure.evaluate(() => window.upload), undefined);
    }
    console.log("GIF conversion passed with and without ImageDecoder");
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
