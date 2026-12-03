import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:4173/");
assert(["http:", "https:"].includes(base.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) && !base.username && !base.password);
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.addInitScript(() => localStorage.setItem("deck.setup.v1", "dismissed"));
  await page.goto(new URL("#/settings/themes", base).href);
  await page.getByRole("button", { name: /^Deck theme:/ }).click();
  await page.getByRole("menuitemradio", { name: "Wasteland Terminal", exact: true }).click();
  await page.getByRole("link", { name: "General", exact: true }).click();
  await page.getByRole("button", { name: /^App appearance:/ }).click();
  await page.getByRole("menuitemradio", { name: "Light", exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "light");
  await page.getByRole("link", { name: "Back to editor", exact: true }).click();
  await page.locator('iframe[title$="themed controls"]').first().waitFor();
  assert.equal(await page.locator(".app-shell").getAttribute("data-editor-palette"), null);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await page.reload();
  await page.locator('iframe[title$="themed controls"]').first().waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await page.goto(new URL("#/settings/themes", base).href);
  await page.getByRole("button", { name: /^Deck theme:/ }).click();
  await page.getByRole("menuitemradio", { name: "Glass", exact: true }).click();
  await page.goto(new URL("#/phone", base).href);
  await page.locator(".phone-shell").waitFor();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  assert.equal(await page.locator(".phone-shell").getAttribute("data-appearance"), "glass");
  await page.goto(new URL("#/settings/general", base).href);
  await page.getByRole("button", { name: /^App appearance:/ }).click();
  await page.getByRole("menuitemradio", { name: "Dark", exact: true }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === "dark");
  await page.reload();
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark");
  console.log("App appearance, terminal deck, local phone preview and reload checks passed (browser only).");
} finally { await browser.close(); }
