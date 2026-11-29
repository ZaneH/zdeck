import assert from "node:assert/strict";
import { chromium } from "playwright";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:4173/");
assert(["http:", "https:"].includes(base.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname)
  && !base.username && !base.password, "Use a local preview URL without credentials");
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.addInitScript(() => localStorage.setItem("deck.setup.v1", "dismissed"));
  await page.goto(new URL("#/settings/general", base).href);
  await page.getByRole("button", { name: /^Theme:/ }).click();
  await page.getByRole("menuitemradio", { name: "Wasteland Terminal", exact: true }).click();
  await page.getByRole("link", { name: "Back to editor", exact: true }).click();
  await page.locator('iframe[title$="themed controls"]').first().waitFor();
  await page.frameLocator('iframe[title$="themed controls"]').first().locator(".control-tile").first().waitFor();
  const inspect = () => page.evaluate(() => {
    const shell = document.querySelector(".app-shell"), topbar = document.querySelector(".topbar");
    const style = getComputedStyle(shell), top = getComputedStyle(topbar);
    return { scoped: shell.getAttribute("data-editor-palette"), background: style.backgroundColor,
      text: style.color, topbarText: top.color, paletteBg: top.getPropertyValue("--bg").trim(),
      rootBg: getComputedStyle(document.documentElement).getPropertyValue("--bg").trim(),
      rootInlinePalette: document.documentElement.style.getPropertyValue("--bg"),
      footerBg: getComputedStyle(document.querySelector(".status-footer")).getPropertyValue("--bg").trim() };
  });
  const before = await inspect();
  if (process.env.CAPTURE_ONLY !== "1") {
    assert.equal(before.scoped, "true");
    assert.equal(before.paletteBg, "#0b0f08");
    assert.equal(before.background, "rgb(11, 15, 8)");
    assert.equal(before.text, "rgb(220, 243, 200)");
    assert.equal(before.topbarText, before.text);
    assert.equal(before.rootBg, "#18191b");
    assert.equal(before.rootInlinePalette, "");
    assert.equal(before.footerBg, "#0b0f08");
  }
  await page.screenshot({ path: process.env.CAPTURE_PATH ?? "/tmp/zdeck-terminal-ambient-after.png" });
  await page.reload();
  await page.locator('iframe[title$="themed controls"]').first().waitFor();
  if (process.env.CAPTURE_ONLY !== "1") assert.deepEqual(await inspect(), before, "Palette and trusted boundaries must survive reload");
  await page.locator(".topbar").getByRole("link", { name: "Open settings", exact: true }).click();
  await page.getByRole("heading", { name: "Appearance", exact: true }).waitFor();
  const settings = await inspect();
  if (process.env.CAPTURE_ONLY !== "1") {
    assert.equal(settings.scoped, null);
    assert.equal(settings.paletteBg, "#18191b");
    assert.equal(settings.topbarText, "rgb(241, 242, 243)");
    assert.equal(settings.rootInlinePalette, "");
  }
  console.log(JSON.stringify({ mode: process.env.CAPTURE_ONLY === "1" ? "Capture only; assertions skipped" : "Checks passed", editor: before, settings,
    scope: "Real browser App palette/navigation/reload; not native or three-OS verification" }, null, 2));
} finally { await browser.close(); }
