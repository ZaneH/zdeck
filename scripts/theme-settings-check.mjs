// Against Vite: CHROME_BIN=... node scripts/theme-settings-check.mjs http://localhost:5173
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://localhost:5173";
const executablePath = process.env.CHROME_BIN ?? (process.platform === "darwin"
  ? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" : undefined);
assert(executablePath, "Set CHROME_BIN to an installed Chromium-based browser.");
const browser = await chromium.launch({ headless: true, executablePath });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 }, reducedMotion: "reduce" });
  await page.goto(base);
  await page.waitForLoadState("networkidle");
  await page.evaluate(async () => {
    const { createDefaultDeck } = await import("/src/lib/deck.ts");
    const { saveDeck } = await import("/src/lib/persistence.ts");
    const deck = createDefaultDeck();
    deck.theme = "subway";
    const first = deck.pages[0].sections[0];
    delete first.theme;
    deck.pages[0].sections = [first, { id: "light-section", name: "Light override", theme: "light", controls: [] }];
    deck.activePageId = deck.pages[0].id;
    localStorage.clear();
    if (!saveDeck(localStorage, deck)) throw Error("Fixture deck was not saved");
    localStorage.setItem("app.appearance.v1", '"dark"');
  });
  await page.reload();
  await page.waitForLoadState("networkidle");
  const subway = page.locator('.deck-section[data-appearance="subway"]');
  const scheme = async (selector, expected) => {
    await page.waitForFunction(([selector, expected]) => document.querySelector(selector)?.style.colorScheme === expected, [selector, expected]);
  };
  await subway.waitFor();
  await scheme('.deck-section[data-appearance="subway"]', "light");
  const savedDeck = await page.evaluate(() => localStorage.getItem("deck.local.v1"));
  const choose = async (label, value) => {
    await page.getByRole("button", { name: new RegExp(`^${label}:`) }).click();
    await page.getByRole("menuitemradio", { name: value, exact: true }).click();
  };
  await page.goto(`${base}/#/settings/general`);
  const general = page.getByRole("region", { name: "General", exact: true });
  await general.getByRole("button", { name: /^App appearance:/ }).waitFor();
  assert.equal(await general.getByRole("button", { name: /^Accent:/ }).count(), 1);
  assert.equal(await general.getByRole("heading", { name: "Theme settings", exact: true }).count(), 0);
  await page.getByRole("link", { name: "Themes", exact: true }).click();
  const themes = page.getByRole("region", { name: "Themes", exact: true });
  const themeSettings = themes.locator(".settings-card").filter({ has: page.getByRole("heading", { name: "Theme settings", exact: true }) });
  await themeSettings.getByRole("heading", { name: "Subway", exact: true }).waitFor();
  await themeSettings.getByRole("button", { name: /^Appearance:/ }).waitFor();
  assert.equal(await themes.getByRole("button", { name: /^(App appearance|Accent):/ }).count(), 0);
  await choose("Appearance", "Match zDeck");
  await page.goto(`${base}/#/`);
  await scheme('.deck-section[data-appearance="subway"]', "dark");
  assert.equal(await subway.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(0, 0, 0)");
  assert.equal(await page.locator('.deck-section[data-appearance="light"]').count(), 1);
  await page.reload();
  await scheme('.deck-section[data-appearance="subway"]', "dark");
  await page.goto(`${base}/#/phone`);
  await scheme(".phone-shell", "dark");
  assert.equal(await page.locator(".phone-shell").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(0, 0, 0)");
  await page.screenshot({ path: "/tmp/zdeck-theme-settings-phone.png", fullPage: true });
  await page.goto(`${base}/#/settings/general`);
  await choose("App appearance", "Light");
  await page.goto(`${base}/#/`);
  await scheme('.deck-section[data-appearance="subway"]', "light");
  await page.goto(`${base}/#/settings/themes`);
  await choose("Appearance", "Dark");
  await page.goto(`${base}/#/`);
  await scheme('.deck-section[data-appearance="subway"]', "dark");
  assert.equal(await page.evaluate(() => localStorage.getItem("deck.local.v1")), savedDeck, "Settings must not rewrite the deck");
  await page.goto(`${base}/#/settings/themes`);
  await page.addInitScript(() => {
    const get = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key) {
      if (key === "app.themeSettings.v1" && sessionStorage.getItem("fixture.failThemeRead")) throw Error("Fixture transient read failure");
      return get.call(this, key);
    };
  });
  const savedDark = await page.evaluate(() => {
    sessionStorage.setItem("fixture.failThemeRead", "true");
    return localStorage.getItem("app.themeSettings.v1");
  });
  await page.reload();
  await themeSettings.getByRole("alert").filter({ hasText: "could not be loaded" }).waitFor();
  assert.equal(await themeSettings.getByRole("button", { name: /^Appearance:/ }).isEnabled(), true);
  await page.evaluate(() => sessionStorage.removeItem("fixture.failThemeRead"));
  await themeSettings.getByRole("button", { name: "Retry theme settings" }).click();
  await themeSettings.getByRole("alert").waitFor({ state: "hidden" });
  await themeSettings.getByRole("button", { name: "Appearance: Dark", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("app.themeSettings.v1")), savedDark);
  await page.reload();
  await themeSettings.getByRole("button", { name: "Appearance: Dark", exact: true }).waitFor();
  await page.evaluate(() => localStorage.setItem("app.themeSettings.v1", "corrupt"));
  await page.reload();
  for (let i = 0; i < 2; i++) {
    await themeSettings.getByRole("button", { name: "Retry theme settings" }).click();
    assert.equal(await page.evaluate(() => localStorage.getItem("app.themeSettings.v1")), "corrupt");
  }
  await choose("Appearance", "Dark");
  await themeSettings.getByRole("alert").waitFor({ state: "hidden" });
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    window.restoreThemeStorage = () => { Storage.prototype.setItem = set; };
    Storage.prototype.setItem = function (key, value) {
      if (key === "app.themeSettings.v1") throw new Error("Fixture storage full");
      return set.call(this, key, value);
    };
  });
  await choose("Appearance", "Light");
  await themeSettings.getByRole("alert").filter({ hasText: "Theme settings were not saved" }).waitFor();
  await page.getByRole("link", { name: "General", exact: true }).click();
  assert.equal(await general.getByRole("heading", { name: "Theme settings", exact: true }).count(), 0);
  await page.getByRole("link", { name: "Themes", exact: true }).click();
  await themeSettings.getByRole("alert").filter({ hasText: "Theme settings were not saved" }).waitFor();
  await page.evaluate(() => window.restoreThemeStorage());
  await themeSettings.getByRole("button", { name: "Retry theme settings" }).click();
  await themeSettings.getByRole("alert").waitFor({ state: "hidden" });
  await page.reload();
  await themeSettings.getByRole("button", { name: "Appearance: Light", exact: true }).waitFor();
  // Migrate the old explicit choice without deleting its recovery key.
  await page.evaluate(() => {
    localStorage.removeItem("app.themeSettings.v1");
    localStorage.setItem("app.subwayAppearance.v1", '"match"');
  });
  await page.reload();
  await themeSettings.getByRole("button", { name: "Appearance: Match zDeck", exact: true }).waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem("app.subwayAppearance.v1")), '"match"');
  await page.setViewportSize({ width: 390, height: 844 });
  await choose("Appearance", "Dark");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.screenshot({ path: "/tmp/zdeck-theme-settings-narrow.png", fullPage: true });
  console.log("PASS: declared settings placement/group/options; default, Match zDeck, app changes, restart, editor/phone styles, unchanged deck, migration, failed-load reread/reload, non-destructive corrupt-input retry, failed-save retry, narrow layout");
} finally { await browser.close(); }
