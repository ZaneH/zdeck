import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";

const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_BIN ? { executablePath: process.env.CHROME_BIN } : {}) });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(process.env.LANDING_URL || "http://localhost:5174", { waitUntil: "networkidle" });
  const navigation = page.getByRole("navigation", { name: "Links" });
  assert.equal(await navigation.getByRole("link", { name: "GitHub" }).getAttribute("href"), "https://github.com/ZaneH/zdeck");
  assert.equal(await navigation.getByRole("link", { name: "Registry" }).getAttribute("href"), "https://zreg.zaaane.com");
  assert.equal(await page.getByRole("link", { name: "View on GitHub" }).getAttribute("href"), "https://github.com/ZaneH/zdeck");
  assert.equal(await page.getByText("In development", { exact: true }).count(), 1);
  assert.equal(await page.getByRole("button", { name: /Download/ }).count(), 0);
  assert.equal(await page.locator(".lp-install, .lp-second-life").count(), 0);
  assert.equal(await page.getByRole("group", { name: "Interactive mini deck" }).count(), 1);
  assert.equal(await page.locator(".lp-hero button, .lp-hero input").count(), 0, "hero is a static illustration");
  for (const [width, height] of [[1440, 1000], [1440, 900], [1440, 768], [1024, 600], [390, 844], [320, 568]]) {
    await page.setViewportSize({ width, height });
    const selector = await page.locator(".lp-lower-tabs").boundingBox();
    assert.ok(selector.y >= height, `selector peeks above the fold at ${width}x${height}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `hero overflow at ${width}x${height}`);
    if (width >= 1024 || height >= 844) {
      const cue = await page.getByRole("link", { name: "Try it" }).boundingBox();
      assert.ok(cue.y + cue.height <= height, `scroll cue below the fold at ${width}x${height}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.screenshot({ path: join(tmpdir(), "zdeck-landing-hero.png") });
  await page.getByRole("link", { name: "Try it" }).click();
  await page.waitForFunction(() => document.activeElement?.id === "explore");
  const showcase = page.locator("#explore");
  const deck = showcase.getByRole("group", { name: "Interactive mini deck" });
  await showcase.getByRole("button", { name: "Pause demo" }).click();
  await deck.getByRole("button", { name: /^Press Camera/ }).click();
  assert.equal(await showcase.locator(".lp-app-heading strong").innerText(), "Desktop");
  await deck.getByRole("button", { name: /^Press Mic live/ }).click();
  assert.equal(await showcase.getByText("Microphone muted").count(), 1);
  await deck.getByRole("button", { name: /^Press Next track/ }).click();
  assert.equal(await showcase.locator(".lp-music-app strong").innerText(), "Lo-Fi Loop 04");
  await deck.getByRole("button", { name: /^Press Play/ }).click();
  assert.match(await showcase.locator(".lp-music-app").innerText(), /Paused/);
  await deck.getByRole("slider").focus();
  await page.keyboard.press("ArrowLeft");
  assert.equal(await showcase.getByRole("meter").getAttribute("value"), "71");
  assert.equal(await showcase.getByRole("button", { name: "Light", exact: true }).isVisible(), true, "themes are visible without expanding a menu");
  assert.equal(await showcase.getByRole("button", { name: "Rose accent" }).isVisible(), true, "accents are visible without expanding a menu");
  for (const theme of ["Light", "Glass", "Terminal", "Macintosh", "Subway", "Dark"]) {
    await showcase.getByRole("button", { name: theme, exact: true }).click();
    assert.equal(await showcase.locator(".lp-showcase-preview").getAttribute("data-appearance"), theme.toLowerCase());
    if (theme === "Glass") {
      const slider = deck.getByRole("slider");
      assert.equal(await slider.getAttribute("aria-orientation"), "vertical");
      const bounds = await slider.boundingBox();
      assert.ok(bounds.height > bounds.width, "Glass slider must render vertically");
      const micBounds = await deck.getByRole("button", { name: /^Press Mic/ }).locator("..").boundingBox();
      assert.ok(Math.abs(micBounds.width - micBounds.height) <= 2, "Glass mic key must stay circular");
      assert.ok(micBounds.width >= 44, "Glass keys keep a usable touch target");
      const playBounds = await deck.getByRole("button", { name: /^Press Play/ }).boundingBox();
      assert.ok(playBounds.width <= 320, "Glass deck stays compact");
      assert.ok(bounds.y < playBounds.y, "volume fits beside scene controls, not stranded below them");
      await showcase.locator(".lp-showcase-preview").screenshot({ path: join(tmpdir(), "zdeck-landing-glass.png") });
    }
  }
  await showcase.getByRole("button", { name: "Rose accent" }).click();
  assert.equal(await showcase.getByRole("button", { name: "Rose accent" }).getAttribute("aria-pressed"), "true");
  await page.screenshot({ path: join(tmpdir(), "zdeck-landing-showcase.png"), fullPage: true });
  await showcase.getByRole("button", { name: "Replay" }).click();
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.waitForTimeout(2600);
  assert.equal(await showcase.locator(".lp-app-heading strong").innerText(), "Camera", "offscreen tour must pause");
  await showcase.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector(".lp-app-heading strong")?.textContent === "Desktop");
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { value: true, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.waitForTimeout(2600);
  assert.equal(await showcase.getByText("Microphone live").count(), 1, "hidden tour must pause");
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await showcase.getByRole("button", { name: "Pause demo" }).click();
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `overflow at ${width}px`);
    await page.screenshot({ path: join(tmpdir(), `zdeck-landing-${width}.png`), fullPage: true });
    for (const theme of ["Glass", "Terminal", "Macintosh", "Subway", "Light", "Dark"]) {
      await showcase.getByRole("button", { name: theme, exact: true }).click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${theme} overflow at ${width}px`);
      if (theme === "Glass") {
        const slider = await deck.getByRole("slider").boundingBox();
        assert.ok(slider.height > slider.width, `Glass slider orientation at ${width}px`);
        await showcase.locator(".lp-showcase-preview").screenshot({ path: join(tmpdir(), `zdeck-landing-glass-${width}.png`) });
      }
    }
  }
  await page.getByRole("link", { name: "Plugin SDK" }).click();
  assert.equal(await page.getByRole("heading", { name: "Make your own shortcut." }).count(), 1);
  assert.equal(await page.locator(".lp-code-pre code").evaluate(code => {
    const keyword = code.querySelector(".hljs-keyword");
    const string = code.querySelector(".hljs-string");
    return !!keyword && !!string && getComputedStyle(keyword).color !== getComputedStyle(code).color
      && getComputedStyle(string).color !== getComputedStyle(keyword).color;
  }), true, "plugin example renders distinct syntax colors");
  await page.getByRole("button", { name: "Try it", exact: true }).click();
  assert.equal(await page.getByRole("heading", { name: "See what a tap can do." }).count(), 1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload({ waitUntil: "networkidle" });
  assert.equal(await page.getByRole("button", { name: "Play demo" }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "Play demo" }).first().isDisabled(), true);
  await page.getByRole("link", { name: "Try it" }).click();
  assert.equal(await page.evaluate(() => document.activeElement?.id), "explore");
  assert.deepEqual(errors, []);
  console.log("PASS: static hero, single demo, first-screen boundaries, release links, explore focus, scene/mic/music/volume, theme/accent, SDK syntax colors, offscreen/hidden pause, 390/320px overflow, reduced motion, no browser errors");
} finally {
  await browser.close();
}
