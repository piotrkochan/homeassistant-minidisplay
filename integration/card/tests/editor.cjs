const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
const { createBackend, openEditor } = require("./editor-fixture.cjs");

let browser;
before(async () => {
  browser = await chromium.launch({ headless: true });
});
after(async () => {
  await browser.close();
});

const editor = (page) => page.locator(".editor-card");
const sidebar = (page) => page.locator("mini-display-scene-sidebar");
const card = (page) => editor(page).locator(".card-settings");
const row = (page, index = 0) => editor(page).locator(".row-panel").nth(index);
const preview = (page, index = 0) =>
  page.locator("mini-display-preview-list > ha-card").nth(index);
const button = (scope, name) =>
  scope.getByRole("button", { name, exact: true });
const radio = (scope, group, name) =>
  scope
    .getByRole("radiogroup", { name: group, exact: true })
    .getByRole("radio", { name, exact: true });
const field = (scope, label) => scope.getByLabel(label, { exact: true });
const select = (scope, name) =>
  scope.getByRole("combobox", { name, exact: true });
const cardTab = (page, name) =>
  card(page).getByRole("tab", { name: new RegExp(`^${name}`) });
const status = (page, message) =>
  editor(page).locator(".sync").getByText(message, { exact: true }).waitFor();
const nativeDialog = (page, accept) =>
  page.once("dialog", (dialog) =>
    accept ? dialog.accept() : dialog.dismiss(),
  );
const pageTab = (page, name) =>
  button(
    editor(page).getByRole("navigation", { name: "Dashboard pages" }),
    name,
  );
const savedPage = (backend, index = 0) =>
  backend.dashboards.desk.default.pages[index];
const save = async (page) => {
  await button(editor(page), "Save").click();
  await status(page, "Saved");
  assert.equal(await button(editor(page), "Save").isDisabled(), true);
};
const menu = async (scope, action, label = "More actions") => {
  await scope.locator(`summary[aria-label="${label}"]`).click();
  await button(scope.getByRole("menu"), action).click();
};
const color = (scope, label) =>
  scope.locator(`mini-display-color-field[label="${label}"] select`);
const changeNumber = async (scope, label, value) => {
  const input = field(scope, label);
  await input.fill(String(value));
  await input.press("Tab");
};
const setup = async (t, options, backend = createBackend(options)) => {
  const session = await openEditor(browser, backend, options);
  session.page.setDefaultTimeout(5000);
  t.after(async () => {
    await session.page.close();
    assert.deepEqual(backend.unexpected, []);
    assert.deepEqual(session.errors, []);
  });
  return { ...session, backend };
};

const chooseType = async (page, type) => {
  await cardTab(page, "Content").click();
  await radio(card(page), "Card type", type).click();
};

test("empty panel offers the HA integration setup", async (t) => {
  const { page } = await setup(t, { empty: true });
  await page.getByText("No Mini Displays yet", { exact: true }).waitFor();
  await button(page, "Add integration").click();
  assert.equal(new URL(page.url()).pathname, "/config/integrations");
});

test("create, rename, duplicate and delete scenes across displays", async (t) => {
  const { page, backend } = await setup(t);
  const side = sidebar(page);
  await select(side, "Display").selectOption("kitchen");
  await editor(page)
    .locator(".editor-title strong")
    .getByText("Kitchen", { exact: true })
    .waitFor();
  await side.getByText("Offline", { exact: true }).waitFor();
  await button(side, "Evening").click();
  await editor(page)
    .getByText("No layout configured for this display.")
    .waitFor();
  await select(side, "Display").selectOption("desk");
  await pageTab(page, "Evening").waitFor();
  await button(side, "Add scene").click();
  await status(page, "Scene created");
  const created = backend.scenes.at(-1);
  assert.equal(created.name, "New scene");
  assert.equal(backend.dashboards.kitchen[created.id], null);
  await button(editor(page), "Create layout").click();
  await status(page, "Unsaved changes");
  await save(page);
  assert.equal(backend.dashboards.desk[created.id].pages.length, 1);

  await menu(side, "Rename", "Scene actions");
  await field(side, "Scene name").fill("Workshop");
  await button(side, "Save").click();
  await button(side, "Workshop").waitFor();
  assert.equal(backend.scenes.at(-1).name, "Workshop");
  await menu(side, "Duplicate", "Scene actions");
  await status(page, "Scene duplicated");
  const duplicate = backend.scenes.at(-1);
  assert.deepEqual(
    backend.dashboards.desk[duplicate.id],
    backend.dashboards.desk[created.id],
  );
  assert.equal(backend.dashboards.kitchen[duplicate.id], null);
  await menu(side, "Set as default", "Scene actions");
  await status(page, "Default scene changed");
  assert.equal(duplicate.is_default, true);
  await side.locator("summary[aria-label='Scene actions']").click();
  assert.equal(await button(side.getByRole("menu"), "Delete").count(), 0);
  await button(side, "Workshop").click();
  await editor(page)
    .locator(".editor-title small")
    .getByText("Workshop", { exact: true })
    .waitFor();
  nativeDialog(page, false);
  await menu(side, "Delete", "Scene actions");
  assert.equal(backend.calls("scene/delete").length, 0);
  nativeDialog(page, true);
  await menu(side, "Delete", "Scene actions");
  await button(side, "Workshop").waitFor({ state: "detached" });
  assert.equal(
    backend.scenes.some((scene) => scene.id === created.id),
    false,
  );
  assert.equal(backend.dashboards.desk[created.id], undefined);
});

test("page settings, transitions, rows and card operations persist on save", async (t) => {
  const { page, backend, mount } = await setup(t);
  const edit = editor(page);
  await edit.locator(".page-summary").click();
  await field(edit, "Page title").fill("Energy");
  await field(edit, "Duration (seconds)").fill("17");
  assert.ok(await field(edit, "Enabled").isDisabled());
  await radio(edit, "Title position", "Bottom").click();
  await edit.getByText("Page appearance", { exact: true }).click();
  await color(edit, "Page background").selectOption("surface");
  await field(edit, "Transparent card backgrounds").check();
  await edit.getByText("Advanced", { exact: true }).click();
  await field(edit, "Page ID").fill("energy");
  await button(edit, "Add page").click();
  await pageTab(page, "Page 2").waitFor();
  const settings = edit.locator(".page-settings");
  if (!(await settings.evaluate((node) => node.open)))
    await settings.locator("summary").first().click();
  await field(settings, "Page title").fill("More");
  await field(settings, "Enabled").uncheck();
  await field(settings, "Show title").uncheck();
  await edit.locator(".transition-summary").click();
  await button(edit.locator(".effect-grid").first(), "Slide").click();
  assert.equal(await radio(edit, "Direction", "Left").count(), 0);
  await radio(edit, "Direction", "Down").click();
  await radio(edit, "Speed", "Fast").click();
  await button(edit, "Apply to all pages").click();
  await pageTab(page, "Energy").click();
  await button(row(page), "Edit row title").click();
  await field(row(page), "Row title").fill("Meters");
  await field(row(page), "Row title").press("Enter");
  await button(row(page), "Add card").click();
  await field(card(page), "Title").fill("Power");
  await select(card(page), "Numeric entity").selectOption("sensor.power");
  await menu(card(page), "Duplicate");
  assert.equal(
    await row(page).locator(".card-tabs button[draggable]").count(),
    3,
  );
  await menu(card(page), "Delete");
  assert.equal(
    await row(page).locator(".card-tabs button[draggable]").count(),
    2,
  );
  await button(row(page), "Add card").click();
  await chooseType(page, "Text");
  await field(card(page), "Title").fill("Message");
  await field(card(page), "Static text").fill("Hello");
  assert.equal(await button(row(page), "Add card").count(), 0);
  await button(row(page), "Message").dragTo(button(row(page), "Clock card"));
  await button(edit, "Add row").click();
  await menu(row(page, 1).locator(".row-head"), "Duplicate");
  assert.equal(await edit.locator(".row-panel").count(), 3);
  await menu(row(page, 2).locator(".row-head"), "Delete");
  await button(page.getByRole("dialog"), "Cancel").click();
  assert.equal(await edit.locator(".row-panel").count(), 3);
  await menu(row(page, 2).locator(".row-head"), "Delete");
  await button(page.getByRole("dialog"), "Delete").click();
  assert.equal(await edit.locator(".row-panel").count(), 2);
  await save(page);
  const pageOne = savedPage(backend);
  assert.equal(pageOne.id, "energy");
  assert.equal(pageOne.title, "Energy");
  assert.equal(pageOne.durationSeconds, 17);
  assert.equal(pageOne.titlePosition, "bottom");
  assert.equal(pageOne.style.background, "surface");
  assert.equal(pageOne.transparentCards, true);
  assert.deepEqual(pageOne.transition, {
    type: "slide",
    direction: "down",
    speed: "fast",
  });
  assert.deepEqual(savedPage(backend, 1).transition, pageOne.transition);
  assert.equal(savedPage(backend, 1).enabled, false);
  assert.equal(savedPage(backend, 1).showTitle, false);
  assert.equal(pageOne.rows[0].title, "Meters");
  assert.deepEqual(
    pageOne.rows[0].cards.map((item) => item.type),
    ["text", "clock", "number"],
  );
  assert.equal(pageOne.rows[0].cards[0].text, "Hello");
  assert.equal(pageOne.rows[0].cards[2].source, "sensor.power");
  await mount();
  await pageTab(page, "More").click();
  nativeDialog(page, false);
  await button(editor(page), "Delete page").click();
  await pageTab(page, "More").waitFor();
  nativeDialog(page, true);
  await button(editor(page), "Delete page").click();
  await pageTab(page, "More").waitFor({ state: "detached" });
  await save(page);
  assert.equal(backend.dashboards.desk.default.pages.length, 1);
});

test("numeric card data, chart, appearance and mappings are reflected in preview and saved", async (t) => {
  const { page, backend } = await setup(t);
  await chooseType(page, "Number");
  const settings = card(page);
  const screen = page.locator("mini-display-preview").first();
  await field(settings, "Title").fill("Power");
  await select(settings, "Numeric entity").selectOption("sensor.power");
  await field(settings, "Unit").fill("W");
  await select(settings, "Progress").selectOption("ring");
  await field(settings, "Minimum").fill("0");
  await field(settings, "Maximum").fill("100");
  const transform = settings.locator("mini-display-value-transform-editor");
  await select(transform, "Precision").selectOption("0");
  await field(transform, "Multiply by").fill("2");
  await field(transform, "Add").fill("1");
  await button(transform, "Absolute").click();
  await field(transform, "Maximum output").fill("100");
  await screen.getByText("85W", { exact: true }).waitFor();

  const graph = settings.locator("mini-display-graph-editor");
  await field(graph, "Background chart").check();
  await button(graph, "Line").click();
  await select(graph, "Aggregation").selectOption("max");
  await changeNumber(graph, "Points", 12);
  await changeNumber(graph, "Line width", 3);
  await field(graph, "Show points").check();
  await field(graph, "Show values").check();
  await graph.getByText("Grid and scale", { exact: true }).click();
  await changeNumber(graph, "Grid lines", 3);

  await cardTab(page, "Appearance").click();
  const value = settings
    .locator(".appearance-section")
    .filter({ has: page.locator("header").filter({ hasText: /^Value$/ }) });
  const title = settings
    .locator(".appearance-section")
    .filter({ has: page.locator("header").filter({ hasText: /^Title$/ }) });
  await color(settings, "Background color").selectOption("surface");
  await color(value, "Text color").selectOption("custom");
  await value.locator('input[type="color"]').first().fill("#aabbcc");
  await select(value, "Font").selectOption("font1");
  await select(value, "Font size").selectOption("large");
  await value
    .locator(".position-field summary")
    .filter({ hasText: /^Position/ })
    .click();
  await radio(value, "Position", "Bottom right").click();
  await value.locator(".effect-field summary").click();
  await select(value, "Effect").selectOption("shadow");
  await changeNumber(value, "Horizontal offset", 4);
  await value.locator("ha-switch input").check();
  await select(value, "Marquee effect").selectOption("loop");
  await changeNumber(value, "Marquee step size", 5);
  await select(title, "Font size").selectOption("small");

  await cardTab(page, "Rules").click();
  const mappings = settings
    .locator("details.mappings")
    .filter({ hasText: "Value mappings" });
  await mappings.locator("summary").click();
  await button(mappings, "Add mapping").click();
  let mapping = mappings.locator(".mapping-rule").first();
  await field(mapping, "Display as").fill("Any range");
  await screen.getByText("Any range", { exact: true }).waitFor();
  await button(mappings, "Add mapping").click();
  mapping = mappings.locator(".mapping-rule").nth(1);
  await field(mapping, "From").fill("80");
  await field(mapping, "To").fill("90");
  await field(mapping, "Display as").fill("High power");
  await mapping
    .locator(".drag-handle")
    .dragTo(mappings.locator(".mapping-rule").first());
  await screen.getByText("High power", { exact: true }).waitFor();

  const colors = settings
    .locator("details.mappings")
    .filter({ hasText: "Color mappings" });
  await colors.locator("summary").click();
  await button(colors, "Add color mapping").click();
  await field(colors, "From").fill("80");
  await field(colors, "To").fill("90");
  await color(colors, "Text color").selectOption("success");
  await save(page);
  const item = savedPage(backend).rows[0].cards[0];
  assert.equal(item.source, "sensor.power");
  assert.equal(item.progress, "ring");
  assert.equal(item.minimum, 0);
  assert.equal(item.maximum, 100);
  assert.deepEqual(item.valueTransform, {
    precision: 0,
    multiply: 2,
    add: 1,
    absolute: true,
    maximum: 100,
  });
  assert.equal(item.graph.type, "line");
  assert.equal(item.graph.aggregation, "max");
  assert.equal(item.graph.points, 12);
  assert.equal(item.graph.lineWidth, 3);
  assert.equal(item.graph.showPoints, true);
  assert.equal(item.graph.showValues, true);
  assert.equal(item.graph.gridLines, 3);
  assert.equal(item.style.foreground, "#aabbcc");
  assert.equal(item.valueStyle.fontFamily, "font1");
  assert.equal(item.valueStyle.fontSize, "large");
  assert.equal(item.valueStyle.horizontalAlign, "right");
  assert.equal(item.valueStyle.verticalAlign, "bottom");
  assert.equal(item.valueStyle.textEffect, "shadow");
  assert.equal(item.valueStyle.effectOffsetX, 4);
  assert.equal(item.valueStyle.marqueeEffect, "loop");
  assert.equal(item.valueStyle.marqueeStepPixels, 5);
  assert.equal(item.titleStyle.fontSize, "small");
  assert.deepEqual(
    item.valueMappings.map((rule) => rule.value),
    ["High power", "Any range"],
  );
  assert.deepEqual(item.colorMappings, [
    { minimum: 80, maximum: 90, foreground: "success" },
  ]);
});

test("status labels, entity updates, text mappings, weather and chart cards", async (t) => {
  const { page, backend } = await setup(t);
  const screen = page.locator("mini-display-preview").first();
  const settings = card(page);
  // The clock starts as the default content card.
  await screen.locator(".value").waitFor();
  assert.match(await screen.locator(".value").textContent(), /\d{1,2}:\d{2}/);
  await chooseType(page, "Status");
  await field(settings, "Title").fill("Internet");
  await select(settings, "State entity").selectOption("binary_sensor.internet");
  await field(settings, "On text").fill("Online");
  await field(settings, "Off text").fill("Offline");
  await screen.getByText("Online", { exact: true }).waitFor();
  await page.evaluate(() => {
    const panel = document.querySelector("mini-display-panel");
    panel.hass = {
      ...panel.hass,
      states: {
        ...panel.hass.states,
        "binary_sensor.internet": { state: "off" },
      },
    };
  });
  await screen.getByText("Offline", { exact: true }).waitFor();
  await button(row(page), "Add card").click();
  await chooseType(page, "Text");
  await field(settings, "Title").fill("Message");
  await select(settings, "Text entity (optional)").selectOption(
    "sensor.message",
  );
  await cardTab(page, "Rules").click();
  const mappings = settings
    .locator("details.mappings")
    .filter({ hasText: "Value mappings" });
  await mappings.locator("summary").click();
  await button(mappings, "Add mapping").click();
  await select(mappings, "Match").selectOption("starts_with");
  await field(mappings, "Text").fill("Rea");
  await field(mappings, "Display as").fill("All good");
  await screen.getByText("All good", { exact: true }).waitFor();
  const colors = settings
    .locator("details.mappings")
    .filter({ hasText: "Color mappings" });
  await colors.locator("summary").click();
  await button(colors, "Add color mapping").click();
  await select(colors, "Match").selectOption("contains");
  await field(colors, "Text").fill("Ready");
  await color(colors, "Background").selectOption("success");
  await button(row(page), "Add card").click();
  await chooseType(page, "Weather");
  await field(settings, "Title").fill("Forecast");
  await settings.locator("ha-form select").first().selectOption("weather.home");
  const weather = settings.locator("mini-display-weather-editor");
  await select(weather, "Weather data").selectOption("hourly");
  await changeNumber(weather, "Number of forecasts", 2);
  await changeNumber(weather, "Hour offset (0 first available)", 1);
  await select(weather, "Arrangement").selectOption("horizontal");
  await select(weather, "Descriptions").selectOption("pl");
  await button(weather, "Icon + temperature").click();
  await screen
    .locator("mini-display-weather-preview")
    .getByText("21°C", { exact: true })
    .first()
    .waitFor();
  assert.equal(
    await screen.locator("mini-display-weather-preview .cell").count(),
    2,
  );
  await button(editor(page), "Add row").click();
  await button(row(page, 1), "Clock card").click();
  await chooseType(page, "Chart");
  await field(settings, "Title").fill("History");
  await settings
    .locator("ha-form select")
    .first()
    .selectOption("sensor.temperature");
  const graph = settings.locator("mini-display-graph-editor");
  await button(graph, "Line").click();
  await changeNumber(graph, "Points", 10);
  await select(graph, "Aggregation").selectOption("last");
  await save(page);
  const [statusCard, textCard, weatherCard] = savedPage(backend).rows[0].cards;
  assert.equal(statusCard.source, "binary_sensor.internet");
  assert.equal(statusCard.onText, "Online");
  assert.equal(statusCard.offText, "Offline");
  assert.deepEqual(textCard.valueMappings, [
    { operator: "starts_with", match: "Rea", value: "All good" },
  ]);
  assert.deepEqual(textCard.colorMappings, [
    { operator: "contains", match: "Ready", background: "success" },
  ]);
  assert.equal(weatherCard.source, "weather.home");
  assert.deepEqual(weatherCard.weather, {
    period: "hourly",
    fields: ["icon", "temperature"],
    layout: "horizontal",
    count: 2,
    offset: 1,
    language: "pl",
  });
  const chart = savedPage(backend).rows[1].cards[0];
  assert.equal(chart.type, "chart");
  assert.equal(chart.source, "sensor.temperature");
  assert.equal(chart.graph.points, 10);
  assert.equal(chart.graph.aggregation, "last");
  assert.ok(
    backend
      .calls("weather")
      .some((request) => request.card.weather?.count === 2),
  );
});

test("visibility rules for cards, rows and pages with validation and nested logic", async (t) => {
  const { page, backend } = await setup(t);
  const edit = editor(page);
  const screen = page.locator("mini-display-preview").first();
  await chooseType(page, "Number");
  await field(card(page), "Title").fill("Power");
  await select(card(page), "Numeric entity").selectOption("sensor.power");
  await cardTab(page, "Rules").click();
  await button(card(page), "Configure").click();
  let dialog = page.getByRole("dialog", { name: "Card visibility" });
  assert.ok(await button(dialog, "Save").isDisabled());
  await field(dialog, "From").fill("50");
  await field(dialog, "To").fill("30");
  await dialog
    .getByRole("alert")
    .getByText("Condition A has an invalid range.", { exact: true })
    .waitFor();
  await field(dialog, "To").fill("100");
  await button(dialog, "Save").click();
  await screen.getByText("No visible content", { exact: true }).waitFor();
  await field(page, "Show hidden cards").check();
  await screen.locator('.hidden-item[aria-label="Power"]').waitFor();
  await field(page, "Show hidden cards").uncheck();
  await button(card(page), "Edit").click();
  await field(dialog, "From").fill("0");
  await button(dialog, "Cancel").click();
  await screen.getByText("No visible content", { exact: true }).waitFor();
  await button(card(page), "Edit").click();
  await field(dialog, "From").fill("0");
  await button(dialog, "Save").click();
  await screen.locator('.card[aria-label="Power"]:not(.hidden-item)').waitFor();
  await menu(row(page).locator(".row-head"), "Visibility");
  dialog = page.getByRole("dialog", { name: "Row visibility" });
  await select(dialog, "Comparison").selectOption("available");
  await select(dialog, "Entity").selectOption("sensor.power");
  await button(dialog, "Save").click();

  await edit.locator(".page-summary").click();
  await button(edit.locator(".page-settings"), "Configure").click();
  dialog = page.getByRole("dialog", { name: "Page visibility" });
  let rules = dialog.locator(".rule");
  await select(rules.first(), "Entity").selectOption("binary_sensor.internet");
  await select(rules.first(), "Value").selectOption("on");
  await button(dialog, "Add condition").click();
  await select(rules.nth(1), "Comparison").selectOption("greater_than");
  await select(rules.nth(1), "Entity").selectOption("sensor.temperature");
  await field(rules.nth(1), "Value").fill("20");
  await select(dialog, "Match").selectOption("or");
  await dialog.getByRole("tab", { name: "Advanced" }).click();
  await button(dialog, "Add group").click();
  const group = dialog.locator(".group.nested");
  await select(group, "Condition").selectOption("rule_b");
  await field(group, "Invert condition").check();
  await button(dialog, "Save").click();
  await save(page);
  const saved = savedPage(backend);
  const cardRule = saved.rows[0].cards[0].visibility.rules[0];
  assert.equal(cardRule.source, "card");
  assert.equal(cardRule.operator, "range");
  assert.equal(cardRule.minimum, 0);
  assert.equal(cardRule.maximum, 100);
  assert.equal(saved.rows[0].visibility.rules[0].operator, "available");
  assert.equal(saved.rows[0].visibility.rules[0].entity, "sensor.power");
  assert.equal(saved.visibility.rules[0].match, "on");
  assert.equal(saved.visibility.rules[1].value, 20);
  assert.equal(saved.visibility.expression.operator, "or");
  assert.deepEqual(saved.visibility.expression.children.at(-1), {
    type: "group",
    operator: "and",
    children: [{ type: "rule", ruleId: "rule_b", negate: true }],
  });
  await button(edit.locator(".page-settings"), "Edit").click();
  await button(
    page.getByRole("dialog", { name: "Page visibility" }),
    "Always visible",
  ).click();
  await save(page);
  assert.equal(savedPage(backend).visibility, undefined);
});

test("image library upload, use in dashboard, protection and deletion", async (t) => {
  const { page, backend, mount } = await setup(t);
  const side = sidebar(page);
  await button(side, "Images (0)").click();
  const manager = page.locator("mini-display-image-manager");
  await manager.getByText("No images", { exact: true }).waitFor();
  await manager.locator('input[type="file"]').setInputFiles({
    name: "red.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP8zwAFTDAGAwATKQED8NgHhAAAAABJRU5ErkJggg==",
      "base64",
    ),
  });
  await manager.getByText("red.png", { exact: true }).waitFor();
  await button(side, "Images (1)").waitFor();
  const uploaded = backend.calls("asset/upload")[0];
  assert.equal(uploaded.width, 3);
  assert.equal(uploaded.height, 2);
  assert.equal(
    Buffer.from(uploaded.data, "base64").subarray(0, 4).toString(),
    "MDI2",
  );
  await button(side, "Default").click();
  await chooseType(page, "Image");
  await card(page)
    .locator("mini-display-image-field select")
    .selectOption(uploaded.asset_id);
  await radio(card(page), "Fit", "Contain").click();
  const imageCard = page.locator("mini-display-preview .image-card").first();
  await imageCard.waitFor();
  assert.equal(
    await imageCard.evaluate((node) => getComputedStyle(node).backgroundSize),
    "contain",
  );
  assert.match(
    await imageCard.evaluate((node) => getComputedStyle(node).backgroundImage),
    /data:image/,
  );
  await editor(page).locator(".page-summary").click();
  await editor(page).getByText("Page appearance", { exact: true }).click();
  const pageBackground = editor(page).locator(
    ".page-appearance mini-display-image-field select",
  );
  await pageBackground.selectOption(uploaded.asset_id);
  await save(page);
  assert.equal(savedPage(backend).backgroundImage, uploaded.asset_id);
  assert.equal(savedPage(backend).rows[0].cards[0].image, uploaded.asset_id);
  assert.equal(savedPage(backend).rows[0].cards[0].imageFit, "contain");
  await mount();
  await button(side, "Images (1)").click();
  await manager.getByText("Used in Default", { exact: true }).waitFor();
  assert.ok(await button(manager, "Delete image").isDisabled());
  await button(side, "Default").click();
  await chooseType(page, "Text");
  await field(card(page), "Static text").fill("Image removed");
  await cardTab(page, "Appearance").click();
  await radio(card(page), "Background", "Image").click();
  await card(page)
    .locator("mini-display-image-field select")
    .selectOption(uploaded.asset_id);
  await save(page);
  assert.equal(
    savedPage(backend).rows[0].cards[0].backgroundImage,
    uploaded.asset_id,
  );
  await card(page).locator("mini-display-image-field select").selectOption("");
  await radio(card(page), "Background", "Color").click();
  await editor(page).locator(".page-summary").click();
  await editor(page).getByText("Page appearance", { exact: true }).click();
  await pageBackground.selectOption("");
  await save(page);
  await mount();
  await button(side, "Images (1)").click();
  await button(manager, "Delete image").click();
  await button(page.getByRole("dialog"), "Cancel").click();
  assert.equal(backend.calls("asset/delete").length, 0);
  await button(manager, "Delete image").click();
  await button(page.getByRole("dialog"), "Delete").click();
  await manager.getByText("No images", { exact: true }).waitFor();
  assert.equal(backend.calls("asset/delete")[0].asset_id, uploaded.asset_id);
  assert.deepEqual(backend.assets.desk, []);
});

test("free layout supports adding, moving, resizing and reordering items", async (t) => {
  const { page, backend } = await setup(t);
  const edit = editor(page);
  const screen = page.locator("mini-display-preview").first();
  await radio(edit, "Layout", "Free layout").click();
  const items = edit.getByRole("navigation", { name: "Items" });
  await button(
    edit.getByRole("navigation", { name: "Add item" }),
    "text",
  ).click();
  await field(card(page), "Title").fill("Free text");
  await field(card(page), "Static text").fill("Move me");
  const item = screen.locator('.card[aria-label="Free text"]');
  const value = item.locator('[data-part="value"]');
  await value.scrollIntoViewIfNeeded();
  const box = await value.boundingBox();
  await page.mouse.move(box.x + 5, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 29, box.y + 29, { steps: 6 });
  await page.mouse.up();
  await value.hover();
  const handle = value.locator(".resize-handle");
  const corner = await handle.boundingBox();
  await page.mouse.move(
    corner.x + corner.width / 2,
    corner.y + corner.height / 2,
  );
  await page.mouse.down();
  await page.mouse.move(
    corner.x + corner.width / 2 + 24,
    corner.y + corner.height / 2 + 24,
    { steps: 6 },
  );
  await page.mouse.up();
  await button(edit, "Send backward").click();
  await save(page);
  const layout = savedPage(backend);
  assert.equal(layout.layout, "free");
  assert.deepEqual(
    layout.rows[0].cards.map((item) => item.type),
    ["text", "clock"],
  );
  const free = layout.rows[0].cards[0];
  assert.deepEqual(free.frame, { x: 5, y: 5, width: 50, height: 30 });
  assert.ok(free.valueFrame.x > 5 && free.valueFrame.y > 15);
  assert.ok(free.valueFrame.width > 50);
  assert.equal(free.titleFrame.x, 5);
  await button(items, "Free text").click();
  await button(edit, "Bring forward").click();
  await button(
    edit.getByRole("navigation", { name: "Add item" }),
    "status",
  ).click();
  await menu(card(page), "Delete");
  assert.equal(await items.getByRole("button").count(), 2);
  await radio(edit, "Layout", "Rows").click();
  await save(page);
  assert.equal(savedPage(backend).layout, "rows");
  assert.deepEqual(
    savedPage(backend).rows[0].cards.map((item) => item.type),
    ["clock", "text"],
  );
});

test("temporary preview updates, schema, save retries, discard and activation", async (t) => {
  const { page, backend } = await setup(t);
  const edit = editor(page);
  const desk = preview(page);
  await button(sidebar(page), "Evening").click();
  await pageTab(page, "Evening").waitFor();
  await button(desk, "Show temporary preview").click();
  await status(page, "Preview shown for 5 minutes");
  assert.equal(backend.previews.desk.scene_id, "evening");
  assert.equal(backend.previews.desk.page_id, "page_1");
  await chooseType(page, "Text");
  await field(card(page), "Static text").fill("Draft only");
  await page.waitForFunction(() =>
    window.requests.some(
      (request) =>
        request.type === "mini_display/scene/preview/start" &&
        request.update &&
        request.dashboard.pages[0].rows[0].cards[0].text === "Draft only",
    ),
  );
  assert.equal(
    backend.dashboards.desk.evening.pages[0].rows[0].cards[0].type,
    "clock",
  );
  await desk.getByRole("tab", { name: "Schema" }).click();
  const schema = JSON.parse(await desk.locator("pre code").textContent());
  assert.equal(schema.rows[0].cards[0].text, "Draft only");
  assert.ok(await button(desk, "Activate Evening").isDisabled());
  await desk.getByRole("tab", { name: "Preview" }).click();
  await button(desk, "Stop temporary preview").click();
  await status(page, "Preview stopped");
  assert.equal(backend.previews.desk, undefined);

  backend.saveErrors.push({
    code: "invalid_dashboard",
    message: "Invalid card",
  });
  await button(edit, "Save").click();
  await status(page, "Invalid card (invalid_dashboard)");
  assert.equal(await button(edit, "Save").isDisabled(), false);
  assert.equal(backend.calls("dashboard/set").length, 1);
  backend.saveErrors.push({
    code: "display_unavailable",
    message: "Mini-Display did not respond",
  });
  await save(page);
  assert.equal(backend.calls("dashboard/set").length, 3);
  assert.equal(
    backend.dashboards.desk.evening.pages[0].rows[0].cards[0].text,
    "Draft only",
  );
  await field(card(page), "Static text").fill("Discard this");
  await button(edit, "Discard").click();
  await status(page, "Changes discarded");
  assert.equal(
    await field(card(page), "Static text").inputValue(),
    "Draft only",
  );
  await button(desk, "Activate Evening").click();
  await status(page, "Scene activated");
  assert.equal(backend.displays[0].active_scene_id, "evening");
  assert.equal(backend.displays[1].active_scene_id, "default");
  await button(edit, "Add page").click();
  await button(desk, "Show temporary preview").click();
  await status(page, "Preview shown for 5 minutes");
  assert.equal(backend.previews.desk.page_id, "page_2");
  await button(desk, "Previous page").click();
  await button(desk, "Show temporary preview").waitFor();
  assert.equal(backend.previews.desk, undefined);
  assert.equal(
    await pageTab(page, "Evening").getAttribute("aria-pressed"),
    "true",
  );
  await button(desk, "Next page").click();
  assert.equal(
    await pageTab(page, "Page 2").getAttribute("aria-pressed"),
    "true",
  );
  nativeDialog(page, false);
  await button(sidebar(page), "Default").click();
  assert.equal(await pageTab(page, "Page 2").count(), 1);
  nativeDialog(page, true);
  await button(sidebar(page), "Default").click();
  await pageTab(page, "Home").waitFor();
  assert.equal(backend.dashboards.desk.evening.pages.length, 1);
});

test("mobile panel handles switching displays and leaving an unsaved edit", async (t) => {
  const { page, backend } = await setup(t, { width: 390, height: 844 });
  const edit = editor(page);
  await chooseType(page, "Text");
  await field(card(page), "Static text").fill("Desk draft");
  await select(sidebar(page), "Display").selectOption("kitchen");
  await chooseType(page, "Text");
  await field(card(page), "Static text").fill("Kitchen saved");
  await save(page);
  assert.equal(
    backend.dashboards.kitchen.default.pages[0].rows[0].cards[0].text,
    "Kitchen saved",
  );
  assert.equal(
    backend.dashboards.desk.default.pages[0].rows[0].cards[0].type,
    "clock",
  );
  await select(sidebar(page), "Display").selectOption("desk");
  assert.equal(
    await field(card(page), "Static text").inputValue(),
    "Desk draft",
  );
  assert.ok(await button(edit, "Save").isEnabled());
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  );
  await page.getByRole("link", { name: "HA settings" }).click();
  let dialog = page.getByRole("dialog", { name: "Discard changes?" });
  await button(dialog, "Cancel").click();
  assert.equal(new URL(page.url()).pathname, "/");
  await page.getByRole("link", { name: "HA settings" }).click();
  await button(dialog, "Discard and leave").click();
  assert.equal(new URL(page.url()).pathname, "/config");
});

test("recorded chart data and row-layout preview placement", async (t) => {
  const backend = createBackend();
  backend.dashboards.desk.default.pages[0].rows[0].cards = [
    {
      type: "chart",
      title: "History",
      source: "sensor.power",
      graph: {
        type: "line",
        points: 3,
        intervalSeconds: 300,
        aggregation: "mean",
        showValues: true,
        labelEvery: 1,
        decimals: 0,
      },
    },
    { type: "text", title: "Message", text: "Ready" },
  ];
  backend.history = [
    {
      source: "sensor.power",
      intervalSeconds: 300,
      points: 3,
      aggregation: "mean",
      bucket: 0,
      values: [10, 20, 30],
    },
  ];
  const { page } = await setup(t, {}, backend);
  const screen = page.locator("mini-display-preview").first();
  const svg = screen.locator('svg[aria-label="Recorded values"]');
  await svg.waitFor();
  assert.deepEqual(await svg.locator("text").allTextContents(), [
    "10",
    "20",
    "30",
  ]);
  assert.equal(backend.calls("data")[0].config_entry_id, "desk");
  const textCard = screen.locator('.card[aria-label="Message"]');
  await textCard.locator(".value").click();
  await field(card(page), "Title").waitFor();
  assert.equal(await field(card(page), "Title").inputValue(), "Message");
  await textCard.locator(".value").hover();
  const value = await textCard.locator(".value").boundingBox();
  const bounds = await textCard.boundingBox();
  await page.mouse.move(value.x + value.width / 2, value.y + value.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + bounds.width - 5,
    bounds.y + bounds.height - 5,
    { steps: 6 },
  );
  await page.mouse.up();
  const title = await screen.locator(".page-title span").boundingBox();
  const screenBounds = await screen.locator(".screen").boundingBox();
  await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    screenBounds.x + 3,
    screenBounds.y + screenBounds.height / 2,
    { steps: 6 },
  );
  await page.mouse.up();
  await save(page);
  assert.equal(savedPage(backend).titlePosition, "left");
  assert.deepEqual(savedPage(backend).rows[0].cards[1].valueStyle, {
    horizontalAlign: "right",
    verticalAlign: "bottom",
  });
});

test("every transition choice exposes its expected settings in the schema", async (t) => {
  const { page, backend } = await setup(t);
  const edit = editor(page);
  const desk = preview(page);
  await desk.getByRole("tab", { name: "Schema" }).click();
  await edit.locator(".transition-summary").click();
  const choices = {
    None: { type: "none" },
    Random: { type: "random", speed: "normal" },
    Slide: { type: "slide", direction: "up", speed: "normal" },
    Bounce: {
      type: "bounce",
      direction: "up",
      speed: "normal",
      intensity: "subtle",
    },
    Fade: { type: "fade", speed: "normal", intensity: "strong" },
    Wipe: { type: "wipe", direction: "left", speed: "normal" },
    Dissolve: { type: "dissolve", speed: "normal", tileSize: "medium" },
    Curtain: { type: "curtain", direction: "left", speed: "normal" },
    Blinds: { type: "blinds", direction: "left", speed: "normal" },
    Mosaic: { type: "mosaic", speed: "normal", tileSize: "medium" },
    Cascade: { type: "cascade", speed: "normal", tileSize: "medium" },
    Spiral: { type: "spiral", speed: "normal", tileSize: "medium" },
  };
  for (const [label, expected] of Object.entries(choices)) {
    await button(
      edit.locator(".transition-settings .effect-grid"),
      label,
    ).click();
    const schema = JSON.parse(await desk.locator("pre code").textContent());
    assert.deepEqual(schema.transition, expected);
  }
  await radio(edit, "Tile size", "Large").click();
  await radio(edit, "Speed", "Slow").click();
  await save(page);
  assert.deepEqual(savedPage(backend).transition, {
    type: "spiral",
    speed: "slow",
    tileSize: "large",
  });
});
