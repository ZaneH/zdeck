import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import fixture from "./fixtures/theme-packages/midnight-maze.json";
import {
  VALIDATOR_VERSION,
  parseThemeAssetDescriptorBytes,
  type ThemeAsset,
  type ValidatedThemeAssetDescriptor,
} from "../src/lib/themeAssetDescriptor";
import { MAX_PREPARED_ASSET_BYTES, prepareThemeResources } from "../src/lib/themeAssetResources";
import type { ThemeAssetLoader } from "../src/lib/themeAssetResources";
import { validateThemePackage, type CustomThemeReference } from "../src/lib/themePackage";
import { presentationProfiles } from "../src/lib/themePresentation";

const packageValue = validateThemePackage(fixture)!;
const REFERENCE: CustomThemeReference = {
  id: packageValue.id,
  version: packageValue.version,
  digest: "b".repeat(64),
};
const IMAGE_PLACEHOLDER = "aBcD01";
const FONT_PLACEHOLDER = "eFgH02";
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff]);
const FONT_BYTES = new Uint8Array([0x00, 0x01, 0x00, 0x00, 0xfe, 0xed]);
const encoder = new TextEncoder();

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function descriptorBytes(css = `@font-face { font-family: "Test"; src: url("${FONT_PLACEHOLDER}") format("truetype"); }
.surface { background-image: url("${IMAGE_PLACEHOLDER}"); }`) {
  const value = {
    schema: 1,
    reference: { ...REFERENCE },
    validatorVersion: VALIDATOR_VERSION,
    package: structuredClone(packageValue),
    presentation: structuredClone(presentationProfiles.glass),
    css,
    urls: [
      { placeholder: IMAGE_PLACEHOLDER, assetKey: "a0" },
      { placeholder: FONT_PLACEHOLDER, assetKey: "a1" },
    ],
    assets: [
      {
        key: "a0", kind: "image", mime: "image/png", digest: await sha256(IMAGE_BYTES),
        bytes: IMAGE_BYTES.byteLength, width: 8, height: 8, license: "MIT",
      },
      {
        key: "a1", kind: "font", mime: "font/ttf", digest: await sha256(FONT_BYTES),
        bytes: FONT_BYTES.byteLength, license: "OFL-1.1",
      },
    ],
    licenseText: "MIT\n",
  };
  return encoder.encode(JSON.stringify(value));
}

const descriptor = async (css?: string) =>
  parseThemeAssetDescriptorBytes(await descriptorBytes(css), REFERENCE)!;

const bytesFor = (asset: ThemeAsset) => asset.kind === "image" ? IMAGE_BYTES : FONT_BYTES;

let created: Blob[];
let revoked: string[];
let create: MockInstance<typeof URL.createObjectURL>;
let revoke: MockInstance<typeof URL.revokeObjectURL>;

beforeEach(() => {
  created = [];
  revoked = [];
  let next = 0;
  create = vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    created.push(blob as Blob);
    return `blob:test/${++next}`;
  });
  revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation((url) => { revoked.push(String(url)); });
});
afterEach(() => { vi.restoreAllMocks(); });

describe("prepared theme resources", () => {
  it("preserves URL lookalikes in strings and comments, even declared placeholders", async () => {
    const value = await descriptor();
    const lookalikes = `.label::before { content: 'url("unknown") url("${IMAGE_PLACEHOLDER}")'; }\n/*! url("unknown-comment") */\n`;
    value.css = lookalikes + value.css;
    const result = await prepareThemeResources(value, async asset => bytesFor(asset), new AbortController().signal);
    expect(result.css.startsWith(lookalikes)).toBe(true);
    expect(result.css).toContain('background-image: url("blob:test/1")');
    result.dispose();
  });
  it("loads assets sequentially, proves bytes and digest, then replaces exact quoted URLs", async () => {
    const value = await descriptor();
    const signal = new AbortController().signal;
    const calls: { key: string; signal: AbortSignal }[] = [];
    const load: ThemeAssetLoader = async (asset, received) => {
      expect(created).toHaveLength(0);
      calls.push({ key: asset.key, signal: received });
      return bytesFor(asset);
    };

    const result = await prepareThemeResources(value, load, signal);
    expect(calls.map((call) => call.key)).toEqual(["a0", "a1"]);
    expect(calls.every((call) => call.signal === signal)).toBe(true);
    expect(create).toHaveBeenCalledTimes(2);
    expect(created.map((blob) => blob.type)).toEqual(["image/png", "font/ttf"]);
    expect(new Uint8Array(await created[1].arrayBuffer())).toEqual(FONT_BYTES);
    expect(result.css).toBe(`@font-face { font-family: "Test"; src: url("blob:test/2") format("truetype"); }
.surface { background-image: url("blob:test/1"); }`);
    expect(result.css).not.toContain(IMAGE_PLACEHOLDER);
    expect(result.css).not.toContain(FONT_PLACEHOLDER);
    expect(revoke).not.toHaveBeenCalled();

    result.dispose();
    expect(revoked).toEqual(["blob:test/1", "blob:test/2"]);
    result.dispose();
    expect(revoked).toHaveLength(2);
  });

  it("rejects a byte-length mismatch before hashing or creating a URL", async () => {
    const value = await descriptor();
    const load = vi.fn(async (asset: ThemeAsset) =>
      asset.kind === "image" ? new Uint8Array([...IMAGE_BYTES, 0]) : FONT_BYTES);

    await expect(prepareThemeResources(value, load, new AbortController().signal)).rejects.toThrow();
    expect(load).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it("rejects a wrong normalized digest without creating any URL", async () => {
    const value = await descriptor();
    const load = async (asset: ThemeAsset) => {
      const bytes = Uint8Array.from(bytesFor(asset));
      if (asset.kind === "font") bytes[bytes.byteLength - 1] ^= 0xff;
      return bytes;
    };

    await expect(prepareThemeResources(value, load, new AbortController().signal)).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it("keeps preparation atomic when a later asset fails", async () => {
    const value = await descriptor();
    const load = vi.fn(async (asset: ThemeAsset) => {
      if (asset.kind === "font") throw new Error("native load failed");
      return IMAGE_BYTES;
    });

    await expect(prepareThemeResources(value, load, new AbortController().signal)).rejects.toThrow("native load failed");
    expect(load).toHaveBeenCalledTimes(2);
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it("rejects unbound or missing quoted URL dependencies before loading", async () => {
    const unbound = await descriptor(`.surface { background-image: url("not-a-placeholder"); }`);
    const load = vi.fn(async (asset: ThemeAsset) => bytesFor(asset));
    await expect(prepareThemeResources(unbound, load, new AbortController().signal)).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();

    const missing = await descriptor(`.surface { background-image: url("${IMAGE_PLACEHOLDER}"); }`);
    await expect(prepareThemeResources(missing, load, new AbortController().signal)).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it("revokes every created URL when the final Blob URL cannot be created", async () => {
    const value = await descriptor();
    create.mockImplementationOnce(() => { created.push(new Blob()); return "blob:test/1"; });
    create.mockImplementationOnce(() => { throw new Error("URL creation failed"); });

    await expect(prepareThemeResources(value, async (asset: ThemeAsset) => bytesFor(asset), new AbortController().signal))
      .rejects.toThrow("URL creation failed");
    expect(revoked).toEqual(["blob:test/1"]);
  });

  it("does not start loading after abort and honors the signal passed to the loader", async () => {
    const value = await descriptor();
    const load = vi.fn(async (asset: ThemeAsset, signal: AbortSignal) => {
      signal.throwIfAborted();
      return bytesFor(asset);
    });
    const aborted = new AbortController();
    aborted.abort();

    await expect(prepareThemeResources(value, load, aborted.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(load).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();

    const live = new AbortController();
    await expect(prepareThemeResources(value, async (asset, signal) => {
      live.abort();
      signal.throwIfAborted();
      return bytesFor(asset);
    }, live.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(create).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  it("refuses an over-budget descriptor before asking the loader for bytes", async () => {
    const value = await descriptor();
    const oversized = {
      ...value,
      assets: [{ ...value.assets[0], bytes: MAX_PREPARED_ASSET_BYTES + 1 }],
    } as ValidatedThemeAssetDescriptor;
    const load = vi.fn(async (asset: ThemeAsset) => bytesFor(asset));

    await expect(prepareThemeResources(oversized, load, new AbortController().signal)).rejects.toThrow();
    expect(load).not.toHaveBeenCalled();
  });
});
