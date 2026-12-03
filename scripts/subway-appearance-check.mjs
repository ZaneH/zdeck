// Run against Vite: CHROME_BIN=... node scripts/subway-appearance-check.mjs http://127.0.0.1:5173
import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = process.argv[2] ?? "http://127.0.0.1:5173";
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
  await subway.waitFor();
  assert.equal(await subway.getAttribute("data-subway-tone"), "light");
  const savedDeck = await page.evaluate(() => localStorage.getItem("deck.local.v1"));
  const choose = async (label, value) => {
    await page.getByRole("button", { name: new RegExp(`^${label}:`) }).click();
    await page.getByRole("menuitemradio", { name: value, exact: true }).click();
  };
  await page.goto(`${base}/#/settings/general`);
  const general = page.getByRole("region", { name: "General", exact: true });
  const subwayDropdown = page.getByRole("button", { name: /^Subway appearance:/ });
  await general.getByRole("button", { name: /^App appearance:/ }).waitFor();
  assert.equal(await general.getByRole("button", { name: /^Accent:/ }).count(), 1);
  assert.equal(await general.getByRole("button", { name: /^Subway appearance:/ }).count(), 0);
  await page.getByRole("link", { name: "Themes", exact: true }).click();
  const themes = page.getByRole("region", { name: "Themes", exact: true });
  const themeSettings = themes.locator(".settings-card").filter({ has: page.getByRole("heading", { name: "Theme settings", exact: true }) });
  await themeSettings.getByRole("button", { name: /^Subway appearance:/ }).waitFor();
  assert.equal(await themes.getByRole("button", { name: /^(App appearance|Accent):/ }).count(), 0);
  await choose("Subway appearance", "Match zDeck");
  await page.goto(`${base}/#/`);
  await page.waitForSelector('.deck-section[data-subway-tone="dark"]');
  assert.equal(await subway.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(0, 0, 0)");
  assert.equal(await page.locator('.deck-section[data-appearance="light"]').count(), 1);
  await page.reload();
  await page.waitForSelector('.deck-section[data-subway-tone="dark"]');
  await page.goto(`${base}/#/phone`);
  await page.waitForSelector('.phone-shell[data-subway-tone="dark"]');
  assert.equal(await page.locator(".phone-shell").evaluate(el => getComputedStyle(el).backgroundColor), "rgb(0, 0, 0)");
  await page.screenshot({ path: "/tmp/zdeck-subway-dark-phone.png", fullPage: true });
  await page.goto(`${base}/#/settings/general`);
  await choose("App appearance", "Light");
  await page.goto(`${base}/#/`);
  await page.waitForSelector('.deck-section[data-subway-tone="light"]');
  await page.goto(`${base}/#/settings/themes`);
  await choose("Subway appearance", "Dark");
  await page.goto(`${base}/#/`);
  await page.waitForSelector('.deck-section[data-subway-tone="dark"]');
  assert.equal(await page.evaluate(() => localStorage.getItem("deck.local.v1")), savedDeck, "Appearance must not rewrite the deck");
  await page.screenshot({ path: "/tmp/zdeck-subway-dark-editor.png", fullPage: true });
  await page.goto(`${base}/#/settings/themes`);
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "app.subwayAppearance.v1") throw new Error("Fixture storage full");
      return set.call(this, key, value);
    };
  });
  await choose("Subway appearance", "Light");
  await themeSettings.getByRole("alert").filter({ hasText: "Subway appearance was not saved" }).waitFor();
  await page.getByRole("link", { name: "General", exact: true }).click();
  await subwayDropdown.waitFor({ state: "hidden" });
  assert.equal(await subwayDropdown.isVisible(), false);
  assert.equal(await general.getByRole("alert").count(), 0);
  await page.getByRole("link", { name: "Themes", exact: true }).click();
  await themeSettings.getByRole("alert").filter({ hasText: "Subway appearance was not saved" }).waitFor();
  console.log("PASS: General retains App appearance/Accent; Themes holds Subway settings/errors; default Light, Match zDeck, restart, live app changes, explicit Dark, editor/preview propagation, unchanged deck, visible persistence failure across tab switches");
} finally {
  await browser.close();
}
