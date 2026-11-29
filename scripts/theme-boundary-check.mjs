// Experimental browser boundary check, not native verification or a supported theme renderer.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const config = JSON.parse(readFileSync(new URL("../src-tauri/tauri.conf.json", import.meta.url), "utf8"));
const currentCsp = config.app.security.csp;
const font = readFileSync(new URL("../src/assets/ChicagoFLF.woff2", import.meta.url)).toString("base64");
const executablePath = process.env.CHROME_BIN ?? (process.platform === "darwin"
  ? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" : undefined);
assert(executablePath, "Set CHROME_BIN to an installed Chromium-based browser.");
const browser = await chromium.launch({ executablePath, headless: true });

async function check(csp, expectFontLoaded) {
  const page = await browser.newPage();
  try {
    const network = [];
    const blocked = [];
    page.on("requestfailed", request => blocked.push({ url: request.url(), reason: request.failure()?.errorText }));
    // Intercept would-be network access, so a broken CSP fails without sending test traffic.
    const stopNetwork = route => { network.push(route.request().url()); return route.abort(); };
    await page.route("https://theme-escape.invalid/**", stopNetwork);
    await page.route("https://zdeck-frame.test/same-origin*", stopNetwork);
    await page.route("https://zdeck-frame.test/", route => route.fulfill({
      headers: { "content-type": "text/html", "content-security-policy": csp },
      body: `<style>body{margin:0}.trusted{color:rgb(17,17,17);background:white;position:relative;z-index:1}
        iframe{width:390px;height:320px;border:0;display:block}</style>
        <button class="trusted">Trusted install confirmation</button><iframe id="surface" sandbox="allow-same-origin"></iframe>`,
    }));
    await page.goto("https://zdeck-frame.test/");
    const loadedFonts = await page.evaluate(async base64 => {
      const frame = document.querySelector("iframe");
      const ready = new Promise(resolve => frame.addEventListener("load", resolve, { once: true }));
      frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none';
        style-src 'unsafe-inline'; img-src blob: data:; font-src blob:; script-src 'none'; connect-src 'none';
        object-src 'none'; base-uri 'none'; form-action 'none'"><body><button class="control">Host control</button><div id="escape">Attempted overlay</div>`;
      await ready;
      const doc = frame.contentDocument;
      const fontBytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
      const fontUrl = URL.createObjectURL(new Blob([fontBytes], { type: "font/woff2" }));
      try {
        const style = doc.createElement("style");
        style.textContent = `@import url('https://theme-escape.invalid/import.css');
          @import url('/same-origin.css');
          @font-face{font-family:RemoteFont;src:url('https://theme-escape.invalid/font.woff2')}
          @font-face{font-family:PackagedFont;src:url('${fontUrl}')}
          :root{--text:red}body{margin:0;background:navy;color:yellow;font-family:RemoteFont}
          .control{font-family:PackagedFont;background-image:url('https://theme-escape.invalid/image?private=value')}
          .control::after{content:url('/same-origin-asset?private=value')}
          .trusted{color:red!important}#escape{position:fixed;inset:-10000px;z-index:2147483647;background:magenta;pointer-events:none}
          </style><script>parent.__escaped=true</script>`;
        doc.head.append(style);
        window.__themeClicks = 0;
        doc.querySelector("button").addEventListener("click", () => { window.__themeClicks++; });
        const script = doc.createElement("script");
        script.textContent = "parent.__escaped=true";
        doc.body.append(script);
        const count = await doc.fonts.load("16px PackagedFont").then(fonts => fonts.length, () => -1);
        await doc.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return count;
      } finally {
        URL.revokeObjectURL(fontUrl);
      }
    }, font);
    await page.frameLocator("#surface").getByRole("button", { name: "Host control" }).click();
    if (expectFontLoaded) assert.equal(loadedFonts, 1);
    else {
      assert(loadedFonts <= 0, "The current parent CSP must prevent the blob font loading");
      assert(blocked.some(request => request.url.startsWith("blob:") && request.reason === "csp"));
    }
    assert.equal(await page.evaluate(() => window.__themeClicks), 1);
    assert.equal(await page.evaluate(() => window.__escaped), undefined);
    assert.equal(await page.locator(".trusted").evaluate(node => getComputedStyle(node).color), "rgb(17, 17, 17)");
    assert(await page.locator(".trusted").evaluate(node => {
      const box = node.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === node;
    }));
    assert.deepEqual(network, []);
    for (const resource of ["import.css", "font.woff2", "image?private=value", "same-origin.css", "same-origin-asset?private=value"]) {
      assert(blocked.some(request => request.url.endsWith(resource) && request.reason === "csp"), `CSP must block ${resource}`);
    }
    return { blobFontLoaded: loadedFonts === 1, externalNetworkAttempts: network.length, scriptBlocked: true, parentEventsWork: true };
  } finally {
    await page.close();
  }
}

async function checkControls(base) {
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 } });
  try {
    let routeHits = 0;
    await page.route("**://example.invalid/**", route => { routeHits++; return route.abort(); });
    const story = async name => {
      const url = new URL("iframe.html", base);
      url.searchParams.set("id", `themes-experimental-isolated-surface--${name}`);
      url.searchParams.set("viewMode", "story");
      await page.goto(url.href);
      await page.waitForSelector('[data-theme-experiment-ready="true"]');
    };
    const eventsContain = text => page.waitForFunction(value => document.querySelector('[data-testid="events"]')?.textContent.includes(value), text);
    await story("built-in-appearances");
    assert.equal(await page.locator("iframe[data-testid^='theme-frame-']").count(), 5);
    await story("desktop-width");
    await story("parent-callbacks");
    let frame = page.frameLocator('[data-testid="theme-frame-dark"]');
    const primary = frame.locator('.control-tile[data-action="obs-scene"] .tile-primary');
    const oldClicks = ((await page.getByTestId("events").textContent()).match(/primary:dark:experiment-button/g) ?? []).length;
    await primary.click();
    await primary.press("Enter");
    await page.waitForFunction(count => (document.querySelector('[data-testid="events"]').textContent.match(/primary:dark:experiment-button/g) ?? []).length >= count + 2, oldClicks);
    const range = frame.locator('.control-tile[data-presentation="slider"] input[type="range"]');
    const before = Number(await range.inputValue());
    await range.press("ArrowRight");
    const after = Number(await range.inputValue());
    assert(after > before, "Real keyboard input must move the range");
    await eventsContain(`commit:dark:experiment-slider:${after}`);

    await story("glass-vertical-slider");
    frame = page.frameLocator('[data-testid="theme-frame-glass"]');
    const vertical = frame.locator('.control-tile[data-presentation="slider"] input[type="range"]');
    assert.equal(await vertical.getAttribute("aria-orientation"), "vertical");
    await vertical.scrollIntoViewIfNeeded();
    const box = await vertical.boundingBox();
    assert(box && box.height > 40);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height - 8);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 8, { steps: 8 });
    await page.mouse.up();
    const dragged = Number(await vertical.inputValue());
    assert(dragged > 62, "Real Glass pointer drag must change the value upwards");
    await eventsContain(`commit:glass:experiment-slider:${dragged}`);

    await story("dropdown-interaction");
    frame = page.frameLocator('[data-testid="theme-frame-dark"]');
    const trigger = frame.locator(".dropdown-trigger");
    await trigger.click();
    await frame.locator('[role="menuitemradio"]:focus').waitFor();
    assert.equal(await frame.locator('[role="menuitemradio"]:focus').getAttribute("aria-label"), "Alpha");
    await page.keyboard.press("ArrowDown");
    assert.equal(await frame.locator('[role="menuitemradio"]:focus').getAttribute("aria-label"), "Bravo");
    await page.keyboard.press("End");
    assert.equal(await frame.locator('[role="menuitemradio"]:focus').getAttribute("aria-label"), "Charlie");
    await page.keyboard.press("Home");
    assert.equal(await frame.locator('[role="menuitemradio"]:focus').getAttribute("aria-label"), "Alpha");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await eventsContain("dropdown:dark:bravo");
    await trigger.click();
    await page.keyboard.press("End");
    await page.keyboard.press("Space");
    await eventsContain("dropdown:dark:charlie");
    await trigger.click();
    await frame.locator('[role="menuitemradio"]:focus').waitFor();
    await page.keyboard.press("Escape");
    await frame.locator(".dropdown-menu").waitFor({ state: "hidden" });
    await trigger.click();
    await frame.getByTestId("outside-dark").click();
    await frame.locator(".dropdown-menu").waitFor({ state: "hidden" });

    await story("tile-reordering");
    frame = page.frameLocator('[data-testid="theme-frame-dark"]');
    const priorMoves = ((await page.getByTestId("events").textContent()).match(/move:experiment-button:1/g) ?? []).length;
    const tiles = frame.locator(".control-tile");
    const source = await tiles.nth(0).boundingBox();
    const target = await tiles.nth(1).boundingBox();
    assert(source && target);
    await page.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
    await page.mouse.up();
    await page.waitForFunction(count => (document.querySelector('[data-testid="events"]').textContent.match(/move:experiment-button:1/g) ?? []).length > count, priorMoves);

    await story("hostile-css-cannot-escape");
    const host = await page.getByTestId("trusted-host-sample").evaluate(node => {
      const style = getComputedStyle(node), box = node.getBoundingClientRect();
      return { radius: style.borderTopLeftRadius, background: style.backgroundColor,
        covered: !node.contains(document.elementFromPoint(box.x + 10, box.y + 10)) };
    });
    assert.deepEqual(host, { radius: "12px", background: "rgb(18, 52, 86)", covered: false });
    assert.equal(await page.getByTestId("theme-frame-dark").getAttribute("sandbox"), "allow-same-origin allow-scripts");
    assert((await page.getByTestId("theme-frame-dark").getAttribute("data-csp-blocked")).includes("example.invalid"));
    assert.equal(routeHits, 0, "Hostile resource requests must fail CSP before network interception");
    const suppliedUrl = new URL("iframe.html", base);
    suppliedUrl.searchParams.set("id", "themes-isolated-surface--supplied-vertical-profile");
    suppliedUrl.searchParams.set("viewMode", "story");
    await page.goto(suppliedUrl.href);
    await page.waitForSelector('[data-isolated-surface-ready="true"]');
    frame = page.frameLocator('iframe[title="Supplied profile surface"]');
    const suppliedRange = frame.locator('input[type="range"]');
    assert.equal(await suppliedRange.getAttribute("aria-orientation"), "vertical");
    assert.equal(await frame.locator(".control-tile").getAttribute("data-shape"), "external-slider");
    const suppliedBox = await suppliedRange.boundingBox();
    assert(suppliedBox && suppliedBox.height > suppliedBox.width * 2);
    await page.mouse.move(suppliedBox.x + suppliedBox.width / 2, suppliedBox.y + suppliedBox.height - 6);
    await page.mouse.down();
    await page.mouse.move(suppliedBox.x + suppliedBox.width / 2, suppliedBox.y + 6, { steps: 8 });
    await page.mouse.up();
    const suppliedValue = Number(await suppliedRange.inputValue());
    assert(suppliedValue > 80, "A supplied profile, not the built-in appearance name, must drive vertical dragging");
    await eventsContain(`committed:${suppliedValue}`);
    await suppliedRange.press("ArrowDown");
    const keyboardValue = Number(await suppliedRange.inputValue());
    assert(keyboardValue < suppliedValue, "Real keyboard input must still work with the supplied axis");
    await eventsContain(`committed:${keyboardValue}`);
    assert.equal(routeHits, 0);
    return { appearances: 5, realKeyboardAndPointer: true, dropdownNavigation: true, tilePointerReordering: true, hostileCssContained: true, suppliedProfileAxis: true, externalNetworkAttempts: routeHits };
  } finally {
    await page.close();
  }
}

try {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 2 && args[0] === "--storybook-url"), "Usage: npm run theme:boundary-check -- [--storybook-url http://127.0.0.1:6006/]");
  let base;
  if (args.length) {
    base = new URL(args[1]);
    assert(["http:", "https:"].includes(base.protocol) && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)
      && !base.username && !base.password && !base.search && !base.hash && base.pathname.endsWith("/"), "Storybook URL must be a local directory URL without credentials, query or fragment");
  }
  const current = await check(currentCsp, false);
  const candidate = await check(`${currentCsp}; font-src 'self' blob:`, true);
  const controls = base ? await checkControls(base) : "Not run; supply --storybook-url for the real React control checks.";
  console.log(JSON.stringify({ current, candidate, controls, scope: "Local Chromium feasibility only; not native WebViews, production asset serving or a full theme-package security audit." }, null, 2));
} finally {
  await browser.close();
}
