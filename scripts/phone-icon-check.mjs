#!/usr/bin/env node
// Focused real-browser check for the phone's public CSP + isolated theme frame.
// Uses the actual PUBLIC_CSP literal from src-tauri/src/remote.rs, the actual
// FRAME_CSP literal from IsolatedThemeSurface.tsx, and the actual Spotify icon
// data URLs from plugins/spotify/manifest.json. No network, OBS or phone device.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (path) => readFileSync(join(ROOT, path), "utf8");

const publicCsp = /const PUBLIC_CSP: &str = "([^"]+)";/.exec(read("src-tauri/src/remote.rs"))?.[1];
if (!publicCsp) throw new Error("PUBLIC_CSP not found in src-tauri/src/remote.rs");
const frameSource = read("src/components/IsolatedThemeSurface.tsx");
const frameCsp = [...(/const FRAME_CSP =\s*([\s\S]*?);\n\/\/ Static document/.exec(frameSource)?.[1] ?? "")
  .matchAll(/"([^"]*)"/g)].map((match) => match[1]).join("");
if (!frameCsp) throw new Error("FRAME_CSP not found in src/components/IsolatedThemeSurface.tsx");
const frameDocument = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${frameCsp}"><style>html,body{margin:0;padding:0}body{display:flow-root}</style></head><body></body></html>`;
const icons = JSON.parse(read("plugins/spotify/manifest.json")).icons.map(({ id, src }) => ({ id, src }));
const externalPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4oxGFFTEMLQkAUUZXgddmnHIAAAAASUVORK5CYII=", "base64");

const escapeAttribute = (value) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
const page = `<!doctype html><html><head><meta charset="utf-8"><title>phone icon check</title></head><body>
<iframe id="frame" sandbox="allow-same-origin allow-scripts" srcdoc="${escapeAttribute(frameDocument)}"></iframe>
<div id="nonisolated"></div>
<script src="/check.js"></script>
</body></html>`;

const server = createServer((request, response) => {
  if (request.url === "/") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8", "content-security-policy": publicCsp });
    response.end(page);
  } else if (request.url === "/check.js") {
    response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    response.end(checkScript);
  } else if (request.url === "/icons.json") {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(icons));
  } else if (request.url === "/external.png") {
    response.writeHead(200, { "content-type": "image/png" });
    response.end(externalPng);
  } else {
    response.writeHead(404);
    response.end("not found");
  }
});

const checkScript = `(async () => {
  const results = [];
  const violations = [];
  const check = (name, ok, detail = "") => {
    results.push({ name, ok, detail });
    console.log(\`\${ok ? "PASS" : "FAIL"} \${name}\${detail ? \` — \${detail}\` : ""}\`);
  };
  const record = (event) => violations.push({
    blockedURI: event.blockedURI, violatedDirective: event.violatedDirective,
    sourceFile: event.sourceFile, lineNumber: event.lineNumber,
  });
  document.addEventListener("securitypolicyviolation", record);
  try {
    const frame = document.getElementById("frame");
    await new Promise((resolve) => {
      if (frame.contentDocument?.readyState === "complete") resolve();
      else frame.addEventListener("load", resolve, { once: true });
    });
    const doc = frame.contentDocument;
    const win = frame.contentWindow;
    doc.addEventListener("securitypolicyviolation", record);

    const spotifyIcons = await (await fetch("/icons.json")).json();
    const blobUrls = spotifyIcons.map(({ src }) => {
      const [header, base64] = src.slice("data:".length).split(",", 2);
      const mime = header.slice(0, header.indexOf(";"));
      const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
      return URL.createObjectURL(new Blob([bytes], { type: mime }));
    });

    for (const icon of spotifyIcons) {
      const image = document.createElement("img");
      image.src = icon.src;
      document.getElementById("nonisolated").append(image);
      await image.decode().catch(() => {});
      check(\`nonisolated \${icon.id} data icon paints\`, image.complete && image.naturalWidth > 0,
        \`complete=\${image.complete} naturalWidth=\${image.naturalWidth}\`);
    }

    for (let index = 0; index < spotifyIcons.length; index += 1) {
      const image = doc.createElement("img");
      image.src = blobUrls[index];
      doc.body.append(image);
      await image.decode().catch(() => {});
      check(\`isolated \${spotifyIcons[index].id} blob icon paints\`, image.complete && image.naturalWidth > 0,
        \`complete=\${image.complete} naturalWidth=\${image.naturalWidth}\`);
    }

    const external = doc.createElement("img");
    external.src = "/external.png";
    doc.body.append(external);
    await new Promise((resolve) => setTimeout(resolve, 300));
    check("isolated frame still blocks external image", !(external.complete && external.naturalWidth > 0),
      \`complete=\${external.complete} naturalWidth=\${external.naturalWidth}\`);

    const script = doc.createElement("script");
    script.textContent = "window.__frameScriptRan = true";
    doc.body.append(script);
    await new Promise((resolve) => setTimeout(resolve, 100));
    check("isolated frame still blocks script", win.__frameScriptRan !== true);

    let connectBlocked = false;
    try { await win.fetch("/icons.json"); } catch { connectBlocked = true; }
    check("isolated frame still blocks connect", connectBlocked);

    const meta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content");
    check("isolated frame CSP unchanged and blob-only", meta === ${JSON.stringify(frameCsp)}, meta ?? "missing");
    check("no blob CSP violation", !violations.some((event) => event.blockedURI === "blob" || event.blockedURI.startsWith("blob:")),
      violations.map((event) => \`\${event.violatedDirective} \${event.blockedURI}\`).join("; ") || "none");
    window.__phoneIconCheck = { results, violations };
  } catch (error) {
    results.push({ name: "check script completed", ok: false, detail: String(error?.stack || error) });
    window.__phoneIconCheck = { results, violations };
  }
})();`;

const browserPath = process.env.CHROME_BIN || (process.platform === "darwin"
  ? "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" : "google-chrome");
let browser;
try {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  browser = await chromium.launch({ executablePath: browserPath, headless: true });
  const context = await browser.newContext();
  const tab = await context.newPage();
  const consoleErrors = [];
  tab.on("console", (message) => { if (message.type() === "error") consoleErrors.push(message.text()); });
  tab.on("pageerror", (error) => consoleErrors.push(String(error)));
  await tab.goto(`http://127.0.0.1:${port}/`, { waitUntil: "load" });
  await tab.waitForFunction(() => window.__phoneIconCheck, null, { timeout: 15000 });
  const result = await tab.evaluate(() => window.__phoneIconCheck);
  for (const entry of result.results) {
    console.log(`${entry.ok ? "PASS" : "FAIL"} ${entry.name}${entry.detail ? ` — ${entry.detail}` : ""}`);
  }
  if (result.violations.length) {
    console.log("CSP violations:");
    for (const violation of result.violations) console.log(`  ${violation.violatedDirective} ${violation.blockedURI}`);
  }
  if (consoleErrors.length) {
    console.log("Browser console errors:");
    for (const error of consoleErrors) console.log(`  ${error}`);
  }
  const failed = result.results.filter((entry) => !entry.ok);
  if (failed.length) {
    console.error(`${failed.length} icon/CSP check(s) failed.`);
    process.exitCode = 1;
  } else {
    console.log("All phone icon CSP checks passed.");
  }
} finally {
  await browser?.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
}
