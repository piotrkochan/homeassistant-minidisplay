const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const bundle = fs.readFileSync(
  path.resolve(
    __dirname,
    "../../../custom_components/mini_display/frontend/mini-display-panel.js",
  ),
);
const origin = "http://127.0.0.1:8123";
const states = {
  "sensor.power": { state: "42", attributes: { friendly_name: "Power" } },
  "sensor.temperature": {
    state: "21.5",
    attributes: { friendly_name: "Temperature" },
  },
  "sensor.message": {
    state: "Ready",
    attributes: { friendly_name: "Message" },
  },
  "binary_sensor.internet": {
    state: "on",
    attributes: { friendly_name: "Internet" },
  },
  "weather.home": {
    state: "sunny",
    attributes: { friendly_name: "Home weather" },
  },
};

const copy = (value) => JSON.parse(JSON.stringify(value));
const dashboard = (title = "Home") => ({
  version: 1,
  pages: [
    {
      id: "page_1",
      title,
      durationSeconds: 10,
      enabled: true,
      transition: { type: "none" },
      rows: [
        {
          weight: 1,
          gap: "small",
          cards: [{ type: "clock", format: "24h", showDate: true }],
        },
      ],
    },
  ],
});
const display = (id, title, available) => ({
  config_entry_id: id,
  title,
  available,
  active_scene_id: "default",
  active_scene_name: "Default",
  preview_scene_id: null,
  width: 240,
  height: 240,
  default_font: "builtin",
  refresh_rate_hz: 60,
  fonts: [{ id: "font1", installed: true, name: "Custom font" }],
});

// A stateful WebSocket boundary: every request is captured as it would be sent to HA.
const createBackend = ({ empty = false } = {}) => {
  const backend = {
    displays: empty
      ? []
      : [display("desk", "Desk", true), display("kitchen", "Kitchen", false)],
    scenes: [
      { id: "default", name: "Default", is_default: true },
      { id: "evening", name: "Evening", is_default: false },
    ],
    dashboards: {
      desk: { default: dashboard(), evening: dashboard("Evening") },
      kitchen: { default: dashboard("Kitchen"), evening: null },
    },
    assets: { desk: [], kitchen: [] },
    previews: {},
    history: [],
    requests: [],
    unexpected: [],
    saveErrors: [],
    nextScene: 1,
    calls(type) {
      return this.requests.filter(
        (request) => request.type === `mini_display/${type}`,
      );
    },
    call(message) {
      const request = copy(message);
      this.requests.push(request);
      const { type, config_entry_id: id, scene_id: sceneId } = request;
      const target = () => {
        const result = this.displays.find(
          (item) => item.config_entry_id === id,
        );
        assert.ok(result, `Unknown display: ${id}`);
        return result;
      };
      const scene = (key = sceneId) => {
        const result = this.scenes.find((item) => item.id === key);
        assert.ok(result, `Unknown scene: ${key}`);
        return result;
      };
      const accepted = { accepted: true };
      switch (type) {
        case "mini_display/displays":
          return copy(this.displays);
        case "mini_display/scenes":
          return copy(this.scenes);
        case "mini_display/dashboard/get":
          target();
          scene();
          return copy(this.dashboards[id][sceneId]);
        case "mini_display/dashboard/set":
          target();
          scene();
          if (this.saveErrors.length) return { error: this.saveErrors.shift() };
          this.dashboards[id][sceneId] = request.dashboard;
          return accepted;
        case "mini_display/scene/create":
        case "mini_display/scene/duplicate": {
          const source = type.endsWith("duplicate")
            ? scene(request.source_scene_id)
            : null;
          const created = {
            id: `scene_${this.nextScene++}`,
            name: source ? `${source.name} copy` : request.name,
            is_default: false,
          };
          this.scenes.push(created);
          for (const layouts of Object.values(this.dashboards)) {
            layouts[created.id] = source ? copy(layouts[source.id]) : null;
          }
          return copy(created);
        }
        case "mini_display/scene/rename":
          scene().name = request.name;
          for (const item of this.displays) {
            if (item.active_scene_id === sceneId)
              item.active_scene_name = request.name;
          }
          return accepted;
        case "mini_display/scene/default":
          scene();
          for (const item of this.scenes) item.is_default = item.id === sceneId;
          return accepted;
        case "mini_display/scene/delete":
          assert.equal(scene().is_default, false);
          this.scenes = this.scenes.filter((item) => item.id !== sceneId);
          for (const layouts of Object.values(this.dashboards))
            delete layouts[sceneId];
          return accepted;
        case "mini_display/scene/activate":
          assert.ok(this.dashboards[id][sceneId]);
          Object.assign(target(), {
            active_scene_id: sceneId,
            active_scene_name: scene().name,
            preview_scene_id: null,
          });
          delete this.previews[id];
          return accepted;
        case "mini_display/scene/preview/start":
          target().preview_scene_id = scene().id;
          this.previews[id] = request;
          return accepted;
        case "mini_display/scene/preview/stop":
          target().preview_scene_id = null;
          delete this.previews[id];
          return accepted;
        case "mini_display/assets":
          target();
          return this.assets[id].map((asset) => ({
            ...asset,
            used_by: this.scenes
              .filter((item) => {
                const layout = this.dashboards[id][item.id];
                return layout?.pages.some(
                  (page) =>
                    page.backgroundImage === asset.id ||
                    page.rows.some((row) =>
                      row.cards.some(
                        (card) =>
                          card.image === asset.id ||
                          card.backgroundImage === asset.id,
                      ),
                    ),
                );
              })
              .map((item) => item.name),
          }));
        case "mini_display/asset/upload": {
          target();
          const asset = {
            id: request.asset_id,
            name: request.name,
            width: request.width,
            height: request.height,
            bytes: Buffer.from(request.data, "base64").length,
            preview: request.preview,
          };
          this.assets[id] = [
            ...this.assets[id].filter((item) => item.id !== asset.id),
            asset,
          ];
          return copy(asset);
        }
        case "mini_display/asset/delete":
          target();
          this.assets[id] = this.assets[id].filter(
            (asset) => asset.id !== request.asset_id,
          );
          return { deleted: true };
        case "mini_display/data":
          target();
          return { series: copy(this.history) };
        case "mini_display/weather": {
          const weather = request.card.weather ?? {};
          const count = weather.period === "current" ? 1 : (weather.count ?? 1);
          const sources = Array.from(
            { length: count },
            (_, index) => `weather_${index}`,
          );
          return {
            weather: {
              ...weather,
              sources,
              temperatureUnit: "°C",
              windUnit: "km/h",
            },
            values: Object.fromEntries(
              sources.map((source) => [
                source,
                { available: true, state: "11|21|-2|65|0|12|Now" },
              ]),
            ),
          };
        }
        default:
          this.unexpected.push(request);
          throw new Error(`Unexpected WebSocket command: ${type}`);
      }
    },
  };
  return backend;
};

// Minimal HA-provided controls. The integration's own custom elements and event
// handlers are loaded from its real production bundle.
function installHomeAssistantControls() {
  customElements.define(
    "ha-card",
    class extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: "open" }).innerHTML =
          "<style>:host{display:block;background:var(--card-background-color);border-radius:8px}</style><slot></slot>";
      }
    },
  );
  customElements.define(
    "ha-icon",
    class extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: "open" }).innerHTML =
          "<style>:host{display:inline-block;width:24px;height:24px}</style>";
      }
    },
  );
  customElements.define(
    "ha-button",
    class extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: "open" }).innerHTML =
          "<style>:host{display:inline-flex}button{font:inherit;padding:8px;cursor:pointer;width:100%}button:disabled{cursor:default}</style><button><slot></slot></button>";
        this.control = this.shadowRoot.querySelector("button");
      }
      get disabled() {
        return this.control.disabled;
      }
      set disabled(value) {
        this.control.disabled = Boolean(value);
      }
    },
  );
  customElements.define(
    "ha-textfield",
    class extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: "open" }).innerHTML =
          "<label><span></span><input></label>";
        this.control = this.shadowRoot.querySelector("input");
      }
      connectedCallback() {
        this.shadowRoot.querySelector("span").textContent =
          this.getAttribute("label");
      }
      get value() {
        return this.control.value;
      }
      set value(value) {
        this.control.value = value;
      }
    },
  );
  customElements.define(
    "ha-switch",
    class extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: "open" }).innerHTML =
          '<input type="checkbox" aria-label="Marquee">';
        this.control = this.shadowRoot.querySelector("input");
        this.control.addEventListener("change", () =>
          this.dispatchEvent(new Event("change", { bubbles: true })),
        );
      }
      get checked() {
        return this.control.checked;
      }
      set checked(value) {
        this.control.checked = Boolean(value);
      }
      set disabled(value) {
        this.control.disabled = Boolean(value);
      }
    },
  );
  customElements.define(
    "ha-form",
    class extends HTMLElement {
      constructor() {
        super();
        this.attachShadow({ mode: "open" });
        this.props = {};
      }
      set hass(value) {
        this.update("hass", value);
      }
      set data(value) {
        this.update("data", value);
      }
      set schema(value) {
        this.update("schema", value);
      }
      set computeLabel(value) {
        this.update("computeLabel", value);
      }
      update(key, value) {
        this.props[key] = value;
        if (this.pending) return;
        this.pending = true;
        queueMicrotask(() => {
          this.pending = false;
          const { hass, data, schema, computeLabel } = this.props;
          if (!schema || !hass) return;
          this.shadowRoot.replaceChildren();
          for (const field of schema) {
            const label = document.createElement("label");
            label.textContent = computeLabel?.(field) ?? field.name;
            const select = document.createElement("select");
            select.add(new Option("", ""));
            const domains = field.selector?.entity?.domain;
            const included = field.selector?.entity?.include_entities;
            for (const [entity, state] of Object.entries(hass.states)) {
              if (domains && !domains.includes(entity.split(".")[0])) continue;
              if (included && !included.includes(entity)) continue;
              select.add(
                new Option(state.attributes?.friendly_name ?? entity, entity),
              );
            }
            select.value = data?.[field.name] ?? "";
            select.addEventListener("change", () =>
              this.dispatchEvent(
                new CustomEvent("value-changed", {
                  detail: { value: { ...data, [field.name]: select.value } },
                  bubbles: true,
                  composed: true,
                }),
              ),
            );
            label.append(select);
            this.shadowRoot.append(label);
          }
        });
      }
    },
  );
}

const openEditor = async (
  browser,
  backend,
  { width = 1440, height = 960 } = {},
) => {
  const page = await browser.newPage({ viewport: { width, height } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(installHomeAssistantControls);
  await page.exposeFunction("mockWebSocket", (message) =>
    backend.call(message),
  );
  await page.route(`${origin}/**`, async (route) => {
    const script = route.request().url().endsWith("/panel.js");
    await route.fulfill({
      contentType: script ? "text/javascript" : "text/html",
      body: script
        ? bundle
        : `
      <style>body{margin:0;--primary-text-color:#222;--secondary-text-color:#666;--primary-background-color:#eee;--secondary-background-color:#ddd;--card-background-color:#fff;--divider-color:#ccc;--primary-color:#0088aa;--text-primary-color:#fff;--error-color:#c00}</style>
      <a href="/config">HA settings</a><script type="module" src="/panel.js"></script>
    `,
    });
  });
  const mount = async () => {
    await page.goto(origin);
    await page.evaluate(async (states) => {
      await customElements.whenDefined("mini-display-panel");
      const panel = document.createElement("mini-display-panel");
      window.requests = [];
      panel.hass = {
        states,
        callWS: async (message) => {
          const request = JSON.parse(JSON.stringify(message));
          window.requests.push(request);
          const result = await window.mockWebSocket(request);
          if (result?.error) throw result.error;
          return result;
        },
      };
      document.body.append(panel);
    }, states);
    await page
      .locator(
        backend.displays.length
          ? ".editor-heading"
          : "mini-display-editor .empty",
      )
      .waitFor();
  };
  await mount();
  return { page, errors, mount };
};

module.exports = { createBackend, openEditor };
