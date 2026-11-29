import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:4173/");
assert(["http:", "https:"].includes(base.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)
  && !base.username && !base.password, "Use a local preview URL without credentials");
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.addInitScript(() => {
    localStorage.setItem("deck.setup.v1", "dismissed");
    if (!localStorage.getItem("app.appearance.v1")) localStorage.setItem("app.appearance.v1", JSON.stringify("dark"));
  });
  await page.goto(new URL("#/settings/general", base).href);
  await page.getByRole("button", { name: /^Deck theme:/ }).click();
  await page.getByRole("menuitemradio", { name: "Wasteland Terminal", exact: true }).click();
  await page.getByRole("link", { name: "Back to editor", exact: true }).click();
  await page.locator('iframe[title$="themed controls"]').first().waitFor();
  await page.frameLocator('iframe[title$="themed controls"]').first().locator(".control-tile").first().waitFor();
  const inspect = () => page.evaluate(() => {
    const root = getComputedStyle(document.documentElement), shell = document.querySelector(".app-shell");
    const shellStyle = getComputedStyle(shell), section = document.querySelector(".deck-section");
    const banner = document.querySelector(".update-banner");
    return {
      rootTheme: document.documentElement.dataset.theme,
      shellPalette: shell.getAttribute("data-editor-palette"),
      shellInlineBg: shell.style.getPropertyValue("--bg"),
      rootBg: root.getPropertyValue("--bg").trim(), shellBg: shellStyle.getPropertyValue("--bg").trim(),
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      sectionAppearance: section.dataset.appearance, sectionBg: getComputedStyle(section).getPropertyValue("--bg").trim(),
      footerBg: getComputedStyle(document.querySelector(".status-footer")).getPropertyValue("--bg").trim(),
      bannerSurface: banner ? getComputedStyle(banner).backgroundColor : null,
    };
  });
  const dark = await inspect();
  if (process.env.CAPTURE_ONLY !== "1") {
    assert.equal(dark.rootTheme, "dark", "App appearance owns the root theme");
    assert.equal(dark.shellPalette, null, "The app shell has no editor package palette");
    assert.equal(dark.shellInlineBg, "", "The app shell has no inline package palette");
    assert.equal(dark.rootBg, "#18191b");
    assert.equal(dark.shellBg, dark.rootBg, "App chrome follows the app appearance");
    assert.equal(dark.bodyBackground, "rgb(24, 25, 27)");
    assert.equal(dark.sectionAppearance, "dark");
    assert.equal(dark.sectionBg, "#0b0f08", "The deck section keeps the Terminal palette");
    assert.equal(dark.footerBg, "#18191b", "Trusted footer follows the app appearance");
  }
  await page.evaluate(() => window.dispatchEvent(new Event("deck:update-ready")));
  await page.locator(".update-banner").waitFor();
  if (process.env.CAPTURE_ONLY !== "1") {
    const withBanner = await inspect();
    assert.equal(withBanner.bannerSurface, await page.evaluate(() => {
      const probe = document.createElement("div"); probe.style.color = getComputedStyle(document.documentElement).getPropertyValue("--surface");
      document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color;
    }), "The update banner uses the app surface");
  }
  await page.screenshot({ path: process.env.CAPTURE_PATH ?? "/tmp/zdeck-app-chrome-dark.png" });

  await page.evaluate(() => localStorage.setItem("app.appearance.v1", JSON.stringify("light")));
  await page.reload();
  await page.locator('iframe[title$="themed controls"]').first().waitFor();
  const light = await inspect();
  if (process.env.CAPTURE_ONLY !== "1") {
    assert.equal(light.rootTheme, "light");
    assert.equal(light.shellBg, "#f4f5f6");
    assert.equal(light.bodyBackground, "rgb(244, 245, 246)");
    assert.equal(light.sectionBg, "#0b0f08", "Reload keeps the deck section on Terminal");
    assert.equal(light.footerBg, "#f4f5f6");
  }
  await page.screenshot({ path: process.env.CAPTURE_PATH_LIGHT ?? "/tmp/zdeck-app-chrome-light.png" });
  console.log(JSON.stringify({ mode: process.env.CAPTURE_ONLY === "1" ? "Capture only; assertions skipped" : "Checks passed", dark, light,
    scope: "Real browser app appearance/deck boundary; not native or three-OS verification" }, null, 2));
} finally { await browser.close(); }
