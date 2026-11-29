import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import fontUrl from "../../crates/zdeck-plugin-host/src/theme_font_fixtures/minimal-cff.otf?url";
import { VALIDATOR_VERSION, type ThemeAsset, type ValidatedThemeAssetDescriptor } from "../lib/themeAssetDescriptor";
import type { ThemeAssetLoader } from "../lib/themeAssetResources";
import { validateThemePackage, type CustomThemeReference } from "../lib/themePackage";
import { presentationProfiles, validateThemePresentation } from "../lib/themePresentation";
import { PreparedThemeSurface } from "./PreparedThemeSurface";
import { StyledControlSurface } from "./StyledControlSurface";
import { createDefaultDeck, setCustomTheme } from "../lib/deck";
import { resolveDeckTheme } from "../lib/customThemes";
import type { PreparedRuntimeTheme } from "../lib/runtimeThemes";
import { ACCENTS } from "../lib/types";

// Fixed literal: the frame document is static, so the test pins its CSP exactly.
const FRAME_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src blob:; font-src blob:; " +
  "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

// A real 8x8 PNG fixture. The story loader is the only source of bytes.
const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4oxGFFTEMLQkAUUZXgddmnHIAAAAASUVORK5CYII=";
const PNG_DIGEST = "23672b2af590b21ce6da2a74cb2e70868efc5dcf3ec402a5d15500ec25e53e61";
const PNG_PLACEHOLDER = "aBcD01";
const PNG_BYTES = 74;
const pkg = validateThemePackage(sample)!;
const reference: CustomThemeReference = { id: pkg.id, version: pkg.version, digest: "a".repeat(64) };

const descriptor: ValidatedThemeAssetDescriptor = {
  schema: 1,
  reference,
  validatorVersion: VALIDATOR_VERSION,
  package: pkg,
  presentation: validateThemePresentation(structuredClone(presentationProfiles.glass))!,
  css: `
    .prepared-surface {
      min-height: 220px;
      padding: 20px;
      border-radius: 18px;
      color: #f1f4ff;
      background-color: #10182c;
      background-image: linear-gradient(rgba(5, 6, 12, .2), rgba(5, 6, 12, .8)), url("${PNG_PLACEHOLDER}");
      background-size: cover;
      background-position: center;
    }
    .prepared-surface h2 { margin: 0 0 8px; font-size: 20px; }
    .prepared-surface p { margin: 0; opacity: .8; }
  `,
  urls: [{ placeholder: PNG_PLACEHOLDER, assetKey: "a0" }],
  assets: [{
    key: "a0", kind: "image", mime: "image/png", digest: PNG_DIGEST,
    bytes: PNG_BYTES, width: 8, height: 8, license: "MIT",
  }],
  licenseText: "MIT\n",
};

function pngBytes() {
  return Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const FONT_PLACEHOLDER = "f0nT01";
const FONT_FAMILY = "zDeckTestOutline";
const FONT_CSS = `
  @font-face {
    font-family: "${FONT_FAMILY}";
    src: url("${FONT_PLACEHOLDER}") format("opentype");
  }
  .prepared-font {
    min-height: 120px;
    padding: 20px;
    border-radius: 18px;
    color: #f1f4ff;
    background-color: #10182c;
    font-size: 48px;
  }
  .font-outline { font-family: "${FONT_FAMILY}", monospace; }
  .font-mono { font-family: monospace; }
`;

interface FontFixtureData {
  descriptor: ValidatedThemeAssetDescriptor;
  bytes: Uint8Array<ArrayBuffer>;
  digest: string;
}

let fontFixturePromise: Promise<FontFixtureData> | null = null;
// The unnormalized synthetic CFF fixture is fetched in the host, hashed, then served as a
// Blob. This proves the renderer byte contract, not OTS sanitization or native preparation.
function fontFixture(): Promise<FontFixtureData> {
  fontFixturePromise ??= fetch(fontUrl, { cache: "no-store" }).then(async (response) => {
    if (!response.ok) throw new Error(`theme font fixture failed: ${response.status}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const digest = await sha256Hex(bytes);
    return {
      bytes,
      digest,
      descriptor: {
        schema: 1,
        reference,
        validatorVersion: VALIDATOR_VERSION,
        package: pkg,
        // The dark package's profile is the validated fallback, not a raw cast.
        presentation: validateThemePresentation(structuredClone(presentationProfiles.dark))!,
        css: FONT_CSS,
        urls: [{ placeholder: FONT_PLACEHOLDER, assetKey: "f0" }],
        assets: [{
          key: "f0", kind: "font", mime: "font/otf", digest,
          bytes: bytes.byteLength, license: "MIT",
        }],
        licenseText: "MIT\n",
      },
    };
  });
  return fontFixturePromise;
}

const loadFontFixture: ThemeAssetLoader = async (_asset: ThemeAsset, signal: AbortSignal) => {
  signal.throwIfAborted();
  return Uint8Array.from((await fontFixture()).bytes);
};

function FontFixture() {
  const [fixture, setFixture] = useState<FontFixtureData | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    fontFixture().then((value) => { if (active) setFixture(value); },
      (reason) => { if (active) setError(String(reason)); });
    return () => { active = false; };
  }, []);
  if (error) return <p role="alert">{error}</p>;
  if (!fixture) return <p>Loading theme font fixture…</p>;
  return <div style={{ width: 390, maxWidth: "100%" }}>
    <PreparedThemeSurface title="Prepared font surface" descriptor={fixture.descriptor} load={loadFontFixture}>
      <section className="prepared-font" data-testid="prepared-font">
        <span className="font-outline" data-testid="outline-glyph">△</span>
        <span className="font-mono" data-testid="mono-glyph">△</span>
      </section>
    </PreparedThemeSurface>
  </div>;
}

const loadPng: ThemeAssetLoader = async (_asset: ThemeAsset, signal: AbortSignal) => {
  signal.throwIfAborted();
  return pngBytes();
};

const loadCorrupt: ThemeAssetLoader = async (_asset: ThemeAsset, signal: AbortSignal) => {
  signal.throwIfAborted();
  const bytes = pngBytes();
  bytes[0] ^= 0xff;
  return bytes;
};

// Same valid image bytes, different CSS: proves a descriptor swap restarts the owner.
const alternateDescriptor: ValidatedThemeAssetDescriptor = {
  ...descriptor,
  css: descriptor.css + "\n.prepared-surface { outline: 3px solid rgb(1, 2, 3); }\n",
};

async function imageLoads(url: string) {
  const image = new Image();
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("prepared Blob image did not load"));
    image.src = url;
  });
  return image.naturalWidth === 8;
}

async function urlRevoked(url: string) {
  try { await fetch(url); return false; } catch { return true; }
}

function stylesOf(doc: Document) {
  return Array.from(doc.querySelectorAll("style[data-isolated-surface-styles]"))
    .map((node) => node.textContent ?? "").join("\n");
}

function firstBlobUrl(doc: Document) {
  return /url\("(blob:[^"]+)"\)/.exec(stylesOf(doc))?.[1] ?? "";
}

function Fixture({ load = loadPng }: { load?: ThemeAssetLoader }) {
  return <div style={{ width: 390, maxWidth: "100%" }}>
    <PreparedThemeSurface title="Prepared asset surface" descriptor={descriptor} load={load}>
      <section className="prepared-surface" data-testid="prepared-surface">
        <h2>Asset-backed surface</h2>
        <p>Host controls render inside the blob-only isolated frame.</p>
      </section>
    </PreparedThemeSurface>
  </div>;
}

const FALLBACK_ALERT = "Theme assets could not be loaded. Using the base appearance.";

function InteractiveFallback({ label }: { label: string }) {
  const [count, setCount] = useState(0);
  return <section data-testid="trusted-fallback" aria-label={label}>
    <button type="button" aria-label={`${label} action`} onClick={() => setCount(value => value + 1)}>
      {label}: {count}
    </button>
  </section>;
}

// Held open until the story settles it: proves the trusted fallback while the loader is pending.
function deferredPng() {
  let resolve!: (bytes: Uint8Array<ArrayBuffer>) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<Uint8Array<ArrayBuffer>>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const loadNever: ThemeAssetLoader = () => new Promise(() => {});

function PendingFixture() {
  const [deferred] = useState(deferredPng);
  const [load, setLoad] = useState<ThemeAssetLoader>(() => () => deferred.promise);
  return <div style={{ width: 390, maxWidth: "100%" }}>
    <button type="button" data-testid="defer-load" onClick={() => setLoad(() => loadNever)}>Defer load</button>
    <PreparedThemeSurface title="Prepared pending surface" descriptor={descriptor} load={load}>
      <InteractiveFallback label="Pending theme" />
    </PreparedThemeSurface>
    <button type="button" data-testid="finish-load" onClick={() => deferred.resolve(pngBytes())}>Finish load</button>
  </div>;
}

const meta = {
  title: "Themes/Prepared asset surface",
  component: Fixture,
  parameters: {
    layout: "padded",
    docs: { description: { component: "Reusable isolated theme surface whose caller-provided loader supplies normalized assets. Bytes are length- and digest-checked in the host before Blob URLs exist; the frame keeps its blob-only CSP." } },
  },
} satisfies Meta<typeof Fixture>;
export default meta;
type Story = StoryObj<typeof meta>;

export const PreparedImage: Story = {
  play: async ({ canvasElement }) => {
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Prepared asset surface"]');
      expect(iframe?.contentDocument?.querySelector("[data-testid='prepared-surface']")).toBeTruthy();
    });
    const doc = iframe!.contentDocument!;
    await waitFor(() => {
      const styles = Array.from(doc.querySelectorAll("style[data-isolated-surface-styles]")).map((node) => node.textContent ?? "").join("\n");
      expect(styles).toContain('url("blob:');
      expect(styles).not.toContain(PNG_PLACEHOLDER);
    });
    const styles = Array.from(doc.querySelectorAll("style[data-isolated-surface-styles]")).map((node) => node.textContent ?? "").join("\n");
    const url = /url\("(blob:[^"]+)"\)/.exec(styles)?.[1] ?? "";
    expect(url).not.toBe("");
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("prepared Blob image did not load"));
      image.src = url;
    });
    expect(image.naturalWidth).toBe(8);
    expect(iframe!.getAttribute("sandbox")).toBe("allow-same-origin allow-scripts");
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content"))
      .toContain("img-src blob:");
    canvasElement.dataset.preparedSurfaceReady = "true";
  },
};

export const DigestMismatchFailsClosed: Story = {
  render: () => <Fixture load={loadCorrupt} />,
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[role="alert"]')?.textContent)
      .toBe(FALLBACK_ALERT));
    expect(canvasElement.querySelector("iframe")).toBeNull();
    canvasElement.dataset.preparedSurfaceReady = "true";
  },
};

export const PreparedFontFromBlob: Story = {
  render: () => <FontFixture />,
  parameters: { docs: { description: { story: "The fixture is the repository's original, unnormalized synthetic CFF font served by Vite. The story proves the host digest/length/Blob boundary and the browser font renderer; it does not claim OTS-sanitized or native prepared bytes." } } },
  play: async ({ canvasElement }) => {
    const { bytes, digest } = await fontFixture();
    expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe("OTTO");
    expect(await sha256Hex(bytes)).toBe(digest);

    const host = canvasElement.ownerDocument;
    const hostBaseline = host.fonts.size;
    const hostHasFixtureFace = () => Array.from(host.fonts)
      .some((face) => face.family.replace(/["']/g, "") === FONT_FAMILY);
    expect(hostHasFixtureFace()).toBe(false);

    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Prepared font surface"]');
      expect(iframe?.contentDocument?.querySelector("[data-testid='prepared-font']")).toBeTruthy();
    });
    const doc = iframe!.contentDocument!;
    await waitFor(() => {
      expect(stylesOf(doc)).toContain(`font-family: "${FONT_FAMILY}"`);
      expect(firstBlobUrl(doc)).toContain("blob:");
    });
    const css = stylesOf(doc);
    expect(css).toContain('format("opentype")');
    expect(css).not.toContain(FONT_PLACEHOLDER);
    const fontBlobUrl = /@font-face[^}]*?url\("(blob:[^"]+)"\)/.exec(css)?.[1] ?? "";
    expect(fontBlobUrl).not.toBe("");
    // The actual frame resource is the fetched fixture, not a substituted font.
    const blobBytes = new Uint8Array(await (await fetch(fontBlobUrl)).arrayBuffer());
    expect(blobBytes).toEqual(bytes);

    await doc.fonts.load(`24px "${FONT_FAMILY}"`, "A");
    await waitFor(() => expect(doc.fonts.check(`24px "${FONT_FAMILY}"`, "A")).toBe(true));
    const faces = Array.from(doc.fonts)
      .filter((face) => face.family.replace(/["']/g, "") === FONT_FAMILY);
    expect(faces).toHaveLength(1);
    expect(faces[0].status).toBe("loaded");

    const frameWindow = iframe!.contentWindow!;
    const outline = doc.querySelector<HTMLElement>("[data-testid='outline-glyph']")!;
    const mono = doc.querySelector<HTMLElement>("[data-testid='mono-glyph']")!;
    expect(frameWindow.getComputedStyle(outline).fontFamily).toContain(FONT_FAMILY);
    // A missing face would fall back to monospace and hide the failure; widths must differ.
    const context = doc.createElement("canvas").getContext("2d")!;
    context.font = `48px "${FONT_FAMILY}", monospace`;
    const outlineWidth = context.measureText("△").width;
    context.font = "48px monospace";
    const monoWidth = context.measureText("△").width;
    expect(outlineWidth).toBeGreaterThan(0);
    expect(Math.abs(outlineWidth - monoWidth)).toBeGreaterThan(1);
    expect(Math.abs(outline.getBoundingClientRect().width - mono.getBoundingClientRect().width))
      .toBeGreaterThan(1);

    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content"))
      .toBe(FRAME_CSP);
    expect(iframe!.getAttribute("sandbox")).toBe("allow-same-origin allow-scripts");
    // Nothing leaked a face into the host document or its font set.
    expect(hostHasFixtureFace()).toBe(false);
    expect(host.fonts.size).toBe(hostBaseline);
    expect(Array.from(host.querySelectorAll("style"))
      .some((node) => (node.textContent ?? "").includes(FONT_FAMILY))).toBe(false);
    canvasElement.dataset.preparedFontReady = "true";
  },
};

function LifecycleFixture() {
  const [theme, setTheme] = useState<ValidatedThemeAssetDescriptor>(descriptor);
  // A loader function cannot be stored directly: React would call it as a state initializer/updater.
  const [loadState, setLoadState] = useState<"ok" | "broken">("ok");
  const load = loadState === "ok" ? loadPng : loadCorrupt;
  return <div style={{ width: 390, maxWidth: "100%" }}>
    <button type="button" data-testid="swap-descriptor" onClick={() => setTheme(alternateDescriptor)}>Swap descriptor</button>
    <button type="button" data-testid="break-load" onClick={() => setLoadState("broken")}>Break loader</button>
    <button type="button" data-testid="restore-load" onClick={() => setLoadState("ok")}>Restore loader</button>
    <PreparedThemeSurface title="Prepared lifecycle surface" descriptor={theme} load={load}>
      <section className="prepared-surface" data-testid="prepared-surface">
        <h2>Asset-backed surface</h2>
        <p>The owner restarts when its descriptor or loader authority changes.</p>
      </section>
    </PreparedThemeSurface>
  </div>;
}

export const DescriptorAndLoaderChangeRestartCleanup: Story = {
  render: () => <LifecycleFixture />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const iframe = () => canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Prepared lifecycle surface"]');
    const ready = () => iframe()?.contentDocument?.querySelector("[data-testid='prepared-surface']");

    await waitFor(() => expect(ready()).toBeTruthy());
    const firstUrl = firstBlobUrl(iframe()!.contentDocument!);
    expect(firstUrl).not.toBe("");
    expect(await imageLoads(firstUrl)).toBe(true);

    await userEvent.click(canvas.getByTestId("swap-descriptor"));
    await waitFor(() => {
      expect(ready()).toBeTruthy();
      expect(stylesOf(iframe()!.contentDocument!)).toContain("outline: 3px solid rgb(1, 2, 3)");
    });
    const secondUrl = firstBlobUrl(iframe()!.contentDocument!);
    expect(secondUrl).not.toBe(firstUrl);
    expect(await imageLoads(secondUrl)).toBe(true);
    await waitFor(async () => expect(await urlRevoked(firstUrl)).toBe(true));

    await userEvent.click(canvas.getByTestId("break-load"));
    await waitFor(() => expect(canvasElement.querySelector('[role="alert"]')?.textContent)
      .toBe(FALLBACK_ALERT));
    expect(iframe()).toBeNull();
    await waitFor(async () => expect(await urlRevoked(secondUrl)).toBe(true));

    await userEvent.click(canvas.getByTestId("restore-load"));
    await waitFor(() => expect(ready()).toBeTruthy());
    const thirdUrl = firstBlobUrl(iframe()!.contentDocument!);
    expect(thirdUrl).not.toBe("");
    expect(thirdUrl).not.toBe(secondUrl);
    expect(await imageLoads(thirdUrl)).toBe(true);
    expect(await urlRevoked(secondUrl)).toBe(true);
    canvasElement.dataset.preparedLifecycleReady = "true";
  },
};

export const PendingShowsTrustedControls: Story = {
  render: () => <PendingFixture />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const control = () => canvas.getByRole("button", { name: "Pending theme action" });
    expect(canvasElement.querySelector("iframe")).toBeNull();
    expect(canvasElement.querySelector('[role="alert"]')).toBeNull();
    // Routine pending is silent: no loading copy users could not read in time.
    expect(canvasElement.textContent).not.toMatch(/loading|preparing/i);
    await userEvent.click(control());
    await userEvent.click(control());
    expect(control().textContent).toBe("Pending theme: 2");

    await userEvent.click(canvas.getByTestId("finish-load"));
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Prepared pending surface"]');
      expect(iframe?.contentDocument?.querySelector("[data-testid='trusted-fallback']")).toBeTruthy();
    });
    // The trusted controls moved into the frame; the host keeps no second copy.
    expect(canvasElement.querySelector("[data-testid='trusted-fallback']")).toBeNull();
    expect(firstBlobUrl(iframe!.contentDocument!)).not.toBe("");
    canvasElement.dataset.preparedPendingReady = "true";
  },
};

export const ReadyToPendingFallsBackImmediately: Story = {
  render: () => <PendingFixture />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByTestId("finish-load"));
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Prepared pending surface"]');
      expect(iframe?.contentDocument?.querySelector("[data-testid='trusted-fallback']")).toBeTruthy();
    });
    const staleUrl = firstBlobUrl(iframe!.contentDocument!);
    expect(staleUrl).not.toBe("");

    // The loader change drops the frame before the next load settles: no stale package paint.
    await userEvent.click(canvas.getByTestId("defer-load"));
    expect(canvasElement.querySelector("iframe")).toBeNull();
    expect(canvasElement.querySelector('[role="alert"]')).toBeNull();
    const control = canvas.getByRole("button", { name: "Pending theme action" });
    await userEvent.click(control);
    expect(control.textContent).toBe("Pending theme: 1");
    await waitFor(async () => expect(await urlRevoked(staleUrl)).toBe(true));
    canvasElement.dataset.preparedPendingReady = "true";
  },
};

export const FailureShowsTrustedControls: Story = {
  render: () => <div style={{ width: 390, maxWidth: "100%" }}>
    <PreparedThemeSurface title="Prepared failure surface" descriptor={descriptor} load={loadCorrupt}>
      <InteractiveFallback label="Failed theme" />
    </PreparedThemeSurface>
  </div>,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvasElement.querySelector('[role="alert"]')?.textContent)
      .toBe(FALLBACK_ALERT));
    expect(canvasElement.querySelector("iframe")).toBeNull();
    const control = canvas.getByRole("button", { name: "Failed theme action" });
    await userEvent.click(control);
    expect(control.textContent).toBe("Failed theme: 1");
    // No package CSS, stylesheet or font reaches the host fallback.
    expect(canvasElement.querySelector("style[data-isolated-surface-styles]")).toBeNull();
    expect(Array.from(canvasElement.ownerDocument.querySelectorAll("style"))
      .some(node => (node.textContent ?? "").includes(PNG_PLACEHOLDER))).toBe(false);
    canvasElement.dataset.preparedFallbackReady = "true";
  },
};

function ExplicitFallbackFixture() {
  const [deferred] = useState(deferredPng);
  const [load] = useState<ThemeAssetLoader>(() => () => deferred.promise);
  return <div style={{ width: 390, maxWidth: "100%" }}>
    <button type="button" data-testid="fail-explicit" onClick={() => deferred.reject(new Error("fixture failure"))}>
      Fail load
    </button>
    <PreparedThemeSurface
      title="Prepared explicit fallback surface"
      descriptor={descriptor}
      load={load}
      fallback={<InteractiveFallback label="Explicit fallback" />}
    >
      <p data-testid="theme-child">Theme child</p>
    </PreparedThemeSurface>
  </div>;
}

export const ExplicitFallbackReplacesChildren: Story = {
  render: () => <ExplicitFallbackFixture />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    // Caller-supplied fallback wins while pending, and theme children are not rendered.
    expect(canvasElement.querySelector("[data-testid='theme-child']")).toBeNull();
    const control = canvas.getByRole("button", { name: "Explicit fallback action" });
    await userEvent.click(control);
    expect(control.textContent).toBe("Explicit fallback: 1");

    await userEvent.click(canvas.getByTestId("fail-explicit"));
    await waitFor(() => expect(canvasElement.querySelector('[role="alert"]')?.textContent)
      .toBe(FALLBACK_ALERT));
    // Same fallback node on failure; the theme children still never enter the host.
    expect(canvas.getByRole("button", { name: "Explicit fallback action" })).toBeTruthy();
    expect(canvasElement.querySelector("[data-testid='theme-child']")).toBeNull();
    expect(canvasElement.querySelector("iframe")).toBeNull();
    canvasElement.dataset.preparedFallbackReady = "true";
  },
};

const ACCENT_CSS = ":root { --accent: rgb(255, 0, 0); }\n.accent-probe { color: var(--accent); }";
const accentDescriptor: ValidatedThemeAssetDescriptor = {
  ...descriptor,
  css: descriptor.css + "\n" + ACCENT_CSS,
};
const accentDeck = setCustomTheme(createDefaultDeck(), accentDescriptor.reference, accentDescriptor.package.appearance.base);

function StyledPreparedFixture() {
  const [load, setLoad] = useState<ThemeAssetLoader>(() => loadPng);
  const runtime: PreparedRuntimeTheme = {
    kind: "prepared",
    package: accentDescriptor.package,
    reference: accentDescriptor.reference,
    descriptor: accentDescriptor,
    load,
  };
  const theme = resolveDeckTheme(accentDeck, [runtime]);
  return <div style={{ width: 390, maxWidth: "100%" }}>
    <button type="button" data-testid="break-styled-load" onClick={() => setLoad(() => loadCorrupt)}>Break load</button>
    <StyledControlSurface theme={theme} title="Prepared styled surface" accent={ACCENTS[0].value}>
      <section className="prepared-surface accent-probe" data-testid="styled-surface">
        <h2>Prepared styled surface</h2>
        <button type="button" data-testid="styled-action">Styled action</button>
      </section>
    </StyledControlSurface>
  </div>;
}

export const StyledSurfaceUsesPreparedResourcesAndSafeAccent: Story = {
  render: () => <StyledPreparedFixture />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = canvasElement.querySelector<HTMLIFrameElement>('iframe[title="Prepared styled surface"]');
      expect(iframe?.contentDocument?.querySelector("[data-testid='styled-surface']")).toBeTruthy();
    });
    const doc = iframe!.contentDocument!;
    // Same phone-section wrapper as the legacy path.
    expect(doc.querySelector(".phone-section [data-testid='styled-surface']")).toBeTruthy();
    // The validated accent override comes after the package's own root rule.
    const css = stylesOf(doc);
    expect(css.lastIndexOf("--accent: #4cc9f0")).toBeGreaterThan(css.lastIndexOf("--accent: rgb(255, 0, 0)"));
    const surface = doc.querySelector<HTMLElement>("[data-testid='styled-surface']")!;
    expect(iframe!.contentWindow!.getComputedStyle(surface).color).toBe("rgb(76, 201, 240)");
    expect(css).not.toContain(PNG_PLACEHOLDER);

    await userEvent.click(canvas.getByTestId("break-styled-load"));
    await waitFor(() => expect(canvasElement.querySelector('[role="alert"]')?.textContent)
      .toBe(FALLBACK_ALERT));
    expect(canvasElement.querySelector("iframe")).toBeNull();
    // Trusted fallback keeps the current host controls and receives no package CSS or accent.
    const fallback = canvasElement.querySelector(".phone-section [data-testid='styled-surface']");
    expect(fallback).toBeTruthy();
    expect(fallback?.querySelector("[data-testid='styled-action']")).toBeTruthy();
    expect(canvasElement.querySelector("style[data-isolated-surface-styles]")).toBeNull();
    expect(Array.from(canvasElement.ownerDocument.querySelectorAll("style"))
      .some(node => (node.textContent ?? "").includes("--accent: rgb(255, 0, 0)"))).toBe(false);
    canvasElement.dataset.preparedStyledReady = "true";
  },
};
