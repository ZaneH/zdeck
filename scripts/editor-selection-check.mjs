import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";

const base = new URL(process.argv[2] ?? "http://127.0.0.1:5173/");
assert(["http:", "https:"].includes(base.protocol) && ["127.0.0.1", "localhost", "[::1]"].includes(base.hostname) && !base.username && !base.password, "Use a local URL without credentials");
const browser = process.env.EDITOR_BROWSER === "webkit"
  ? await webkit.launch({ headless: true })
  : await chromium.launch({ executablePath: process.env.CHROME_BIN ?? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", headless: true });
try {
  const assertPointerSelection = async (primary, label) => {
    await primary.page().waitForTimeout(500);
    const result = await primary.evaluate(el => {
      const tile = el.closest('.control-tile'), style = getComputedStyle(tile), focus = document.createElement('span');
      focus.style.borderColor = 'var(--focus)'; tile.append(focus);
      const focusColor = getComputedStyle(focus).borderColor; focus.remove();
      return { selection: el.ownerDocument.getSelection()?.toString(), primaryOutline: getComputedStyle(el).outlineStyle, tileOutline: style.outlineStyle, borderColor: style.borderColor, focusColor, borderWidth: style.borderTopWidth };
    });
    assert.equal(result.selection, '', `${label}: no text selection`);
    assert.equal(result.primaryOutline, 'none', `${label}: no inset ring`);
    assert.equal(result.tileOutline, 'none', `${label}: no outer ring`);
    assert.equal(result.borderColor, result.focusColor, `${label}: border uses focus color`);
    assert.notEqual(result.borderWidth, '0px', `${label}: border is visible`);
  };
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
  await assertPointerSelection(ordinary.nth(1), 'Ordinary tile');
  await ordinary.nth(1).screenshot({ path: `/tmp/selection-ordinary-${process.env.EDITOR_BROWSER ?? 'brave'}.png` });

  await page.locator(".topbar").getByRole("link", { name: "Open settings" }).click();
  await page.getByRole("button", { name: /^Deck theme:/ }).click();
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

  await page.getByRole("button", { name: "Manage pages" }).click();
  await page.locator(".page-select").filter({ hasText: "Media" }).click();
  const play = frame.locator('.control-tile[data-action="media-play-pause"] .tile-primary');
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    await play.scrollIntoViewIfNeeded();
    for (const side of ['right', 'left']) {
      const bounds = await play.boundingBox();
      assert(bounds);
      await page.mouse.move(side === 'right' ? bounds.x + bounds.width - 2 : bounds.x + 2, bounds.y + bounds.height / 2);
      await page.mouse.down();
      try {
        await page.waitForTimeout(200);
        const held = await play.evaluate(el => {
          const tile = el.closest('.control-tile'), doc = el.ownerDocument;
          return {
            active: el.matches(':active'),
            shift: tile.getBoundingClientRect().top - tile.parentElement.getBoundingClientRect().top,
            overflow: doc.documentElement.scrollHeight - doc.documentElement.clientHeight,
            tileOutline: getComputedStyle(tile).outlineStyle,
            primaryOutline: getComputedStyle(el).outlineStyle,
            selection: doc.getSelection()?.toString(),
          };
        });
        assert(held.active, `${width}/${side}: inspect an actual held press`);
        assert.equal(held.shift, 0, `${width}/${side}: selection does not move the tile outside its grid`);
        assert.equal(held.overflow, 0, `${width}/${side}: held press does not create a frame scrollbar`);
        assert.equal(held.tileOutline, 'none', `${width}/${side}: no clipped outer selection outline`);
        assert.equal(held.primaryOutline, 'none', `${width}/${side}: pointer press has no keyboard ring`);
        assert.equal(held.selection, '', `${width}/${side}: no selected text`);
      } finally { await page.mouse.up(); }
      assert.equal(await play.getAttribute('aria-pressed'), 'true', 'Release selects the action');
      await assertPointerSelection(play, `Terminal action ${width}/${side}`);
    }
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  const volume = frame.locator('.control-tile[data-action="volume"]');
  const primary = volume.locator('.tile-primary');
  await volume.locator('.tile-label').click({ clickCount: 2 });
  assert.equal(await primary.getAttribute('aria-pressed'), 'true');
  await assertPointerSelection(primary, 'Terminal slider');
  await volume.screenshot({ path: `/tmp/selection-terminal-${process.env.EDITOR_BROWSER ?? 'brave'}.png` });
  await primary.press('Tab');
  await primary.press('Shift+Tab');
  await primary.press('Enter');
  assert.equal(await primary.getAttribute('aria-pressed'), 'true', 'Keyboard selection remains available');
  assert.notEqual(await primary.evaluate(el => getComputedStyle(el).outlineStyle), 'none', 'Keyboard focus on selected tile remains visible');
  await dock.locator('.presentation-picker summary').click();
  await dock.getByRole('button', { name: 'Dial', exact: true }).click();
  await volume.locator('.tile-label').click({ clickCount: 2 });
  assert.equal(await volume.getAttribute('data-presentation'), 'dial');
  await assertPointerSelection(primary, 'Terminal dial');
  await tiles.nth(1).click();
  await primary.focus();
  await primary.press('Shift');
  assert.notEqual(await primary.evaluate(el => getComputedStyle(el).outlineStyle), 'none', 'Keyboard focus on an unselected tile is visible');
  await primary.press('Enter');
  assert.equal(await primary.getAttribute('aria-pressed'), 'true', 'Keyboard selects the dial');
  await tiles.nth(1).click();
  assert.equal(await tiles.nth(1).evaluate(el => getComputedStyle(el).outlineStyle), 'none', 'Selected action has no inset ring');

  await page.evaluate(() => window.dispatchEvent(new Event('deck:update-ready')));
  const banner = page.locator('.update-banner');
  await banner.waitFor();
  await banner.locator('span').evaluate(el => { el.textContent = 'A new version is ready to reload and install.'; });
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 1000 });
    const metrics = await banner.evaluate(el => {
      const rect = el.getBoundingClientRect(), button = el.querySelector('button').getBoundingClientRect();
      const style = getComputedStyle(el), shell = getComputedStyle(el.closest('.app-shell'));
      return { left: rect.left, right: rect.right, buttonLeft: button.left, buttonRight: button.right, background: style.backgroundColor, surface: shell.getPropertyValue('--surface').trim(), color: style.color, text: shell.getPropertyValue('--text').trim() };
    });
    assert(metrics.left >= 0 && metrics.right <= width && metrics.buttonLeft >= metrics.left && metrics.buttonRight <= metrics.right, 'Update banner and button fit viewport');
    assert(await banner.locator('span').evaluate(el => el.getBoundingClientRect().right <= el.nextElementSibling.getBoundingClientRect().left), 'Long message does not overlap reload');
    assert.equal(metrics.background, await page.evaluate(color => { const el = document.createElement('div'); el.style.color = color; document.body.append(el); const result = getComputedStyle(el).color; el.remove(); return result; }, metrics.surface), 'Update banner uses app surface');
    assert.equal(metrics.color, await page.evaluate(color => { const el = document.createElement('div'); el.style.color = color; document.body.append(el); const result = getComputedStyle(el).color; el.remove(); return result; }, metrics.text), 'Update banner uses app text');
  }
  const boundary = await page.evaluate(() => {
    const root = getComputedStyle(document.documentElement);
    const shell = document.querySelector('.app-shell');
    const section = document.querySelector('.deck-section');
    const alert = document.createElement('div'); alert.setAttribute('role', 'alert'); shell.append(alert);
    const banner = document.querySelector('.update-banner');
    const result = {
      rootTheme: document.documentElement.dataset.theme,
      appSurface: root.getPropertyValue('--surface').trim(),
      shellSurface: getComputedStyle(shell).getPropertyValue('--surface').trim(),
      sectionSurface: getComputedStyle(section).getPropertyValue('--bg').trim(),
      sectionAppearance: section.dataset.appearance,
      banner: getComputedStyle(banner).backgroundColor,
      alertSurface: getComputedStyle(alert).getPropertyValue('--surface').trim(),
    };
    alert.remove(); return result;
  });
  assert.equal(boundary.rootTheme, 'dark', 'App appearance stays dark while the deck uses Terminal');
  assert.equal(boundary.shellSurface, boundary.appSurface, 'App shell inherits the app surface');
  assert.equal(boundary.sectionSurface, '#0b0f08', 'Deck section keeps the Terminal package palette');
  assert.equal(boundary.sectionAppearance, 'dark', 'Deck section resolves the Terminal package over its dark base');
  assert.equal(boundary.banner, await page.evaluate(color => { const el = document.createElement('div'); el.style.color = color; document.body.append(el); const result = getComputedStyle(el).color; el.remove(); return result; }, boundary.appSurface), 'Update banner uses the app surface');
  assert.equal(boundary.alertSurface, boundary.appSurface, 'Alert uses the app surface');
  console.log("Editor selection checks passed: isolated selection, keyboard, drag, app chrome, and themed update banner at desktop and mobile widths.");
} finally { await browser.close(); }
