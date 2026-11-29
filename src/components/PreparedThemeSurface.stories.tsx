import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import { VALIDATOR_VERSION, type ThemeAsset, type ValidatedThemeAssetDescriptor } from "../lib/themeAssetDescriptor";
import type { ThemeAssetLoader } from "../lib/themeAssetResources";
import { validateThemePackage, type CustomThemeReference } from "../lib/themePackage";
import { presentationProfiles, validateThemePresentation } from "../lib/themePresentation";
import { PreparedThemeSurface } from "./PreparedThemeSurface";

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
    expect(iframe!.getAttribute("sandbox")).toBe("allow-same-origin");
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content"))
      .toContain("img-src blob:");
    canvasElement.dataset.preparedSurfaceReady = "true";
  },
};

export const DigestMismatchFailsClosed: Story = {
  render: () => <Fixture load={loadCorrupt} />,
  play: async ({ canvasElement }) => {
    await waitFor(() => expect(canvasElement.querySelector('[role="alert"]')?.textContent)
      .toBe("Theme assets could not be prepared."));
    expect(canvasElement.querySelector("iframe")).toBeNull();
    canvasElement.dataset.preparedSurfaceReady = "true";
  },
};
