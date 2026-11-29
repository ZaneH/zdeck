import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:5173/");
assert(["http:", "https:"].includes(base.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) && !base.username && !base.password, "Use a local URL without credentials");
const browser = process.env.EDITOR_BROWSER === "webkit"
  ? await webkit.launch({ headless: true })
  : await chromium.launch({ executablePath: process.env.CHROME_BIN ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  await page.addInitScript(() => localStorage.setItem("deck.setup.v1", "dismissed"));
  await page.goto(base.href);
  await page.waitForLoadState("networkidle");
  const dock = page.locator("#inspector-sidebar");
  const ordinary = page.locator(".control-tile .tile-primary");
  await page.getByRole("button", { name: "Collapse Inspector sidebar" }).click();
  await ordinary.nth(1).click();
  assert.equal(await ordinary.nth(1).getAttribute("aria-pressed"), "true");
  assert.equal(await dock.isVisible(), true, "Selecting an ordinary tile opens the inspector");

  await page.locator(".topbar").getByRole("link", { name: "Open settings" }).click();
  await page.getByRole("button", { name: /^Theme:/ }).click();
  await page.getByRole("menuitemradio", { name: "Wasteland Terminal", exact: true }).click();
  await page.getByRole("link", { name: "Back to editor" }).click();
  const frame = page.frameLocator('iframe[title$="themed controls"]').first();
  const tiles = frame.locator(".control-tile .tile-primary");
  await tiles.first().waitFor();
  await page.getByRole("button", { name: "Collapse Inspector sidebar" }).click();
  await page.reload();
  await tiles.first().waitFor();
  assert.equal(await dock.isVisible(), false, "Collapsed preference survives reload");
  await tiles.nth(1).click();
  assert.equal(await tiles.nth(1).getAttribute("aria-pressed"), "true");
  assert.equal(await dock.isVisible(), true, "Selecting a framed tile opens the inspector");
  const label = dock.locator("#control-label");
  await label.fill("Edited selection");
  await label.press("Tab");
  assert.equal(await tiles.nth(1).getAttribute("aria-label"), "Select Edited selection");
  await tiles.nth(2).focus();
  await tiles.nth(2).press("Enter");
  assert.equal(await tiles.nth(2).getAttribute("aria-pressed"), "true", "Keyboard selection works in the frame");

  // A drag should reorder without selecting its source or executing an action.
  const source = await tiles.nth(0).boundingBox(), destination = await tiles.nth(1).boundingBox();
  assert(source && destination);
  await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
  await page.mouse.down();
  await page.mouse.move(destination.x + destination.width / 2, destination.y + destination.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.equal(await tiles.nth(0).getAttribute("aria-label"), "Select Edited selection", "Drag reorders tiles");
  assert.equal(await tiles.nth(2).getAttribute("aria-pressed"), "true", "Drag does not select the source");
  assert.equal(await page.locator(".status-footer").getAttribute("data-live"), "false", "Selection and drag do not arm execution");
  const grid = frame.locator(".control-grid");
  const blank = await grid.evaluate(element => {
    const rect = element.getBoundingClientRect();
    for (let y = 2; y < rect.height; y += 3) for (let x = 2; x < rect.width; x += 3) {
      if (element.ownerDocument.elementFromPoint(rect.left + x, rect.top + y) === element) return { x, y };
    }
    return null;
  });
  assert(blank, "Expected blank space in the framed grid");
  await grid.click({ position: blank });
  assert.equal(await tiles.nth(2).getAttribute("aria-pressed"), "false", "Clicking blank framed space deselects");
  await tiles.nth(2).click();
  await page.locator(".reorder-note").click();
  assert.equal(await tiles.nth(2).getAttribute("aria-pressed"), "false", "Clicking blank editor space deselects");
  await page.reload();
  await tiles.first().waitFor();
  assert.equal(await dock.isVisible(), true, "Expanded preference survives reload");
  assert.equal(await tiles.nth(0).getAttribute("aria-label"), "Select Edited selection", "Edited control and reorder survive reload");
  console.log("Editor selection checks passed: ordinary and isolated tiles, inspector edit, keyboard, drag, and blank deselection.");
} finally { await browser.close(); }
