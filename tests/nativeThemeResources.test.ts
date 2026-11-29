import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import fixture from "./fixtures/theme-packages/midnight-maze.json";
import {
  MAX_THEME_DESCRIPTOR_BYTES,
  VALIDATOR_VERSION,
  parseThemeAssetDescriptorBytes,
} from "../src/lib/themeAssetDescriptor";
import {
  MAX_THEME_SUMMARIES,
  MAX_THEME_SUMMARY_BYTES,
  createNativeThemeAssetLoader,
  listNativeThemeSummary,
  loadNativeThemeDescriptor,
  parseThemeCatalogSummary,
  type NativeThemeCatalogSummary,
  type NativeThemeDescriptorHint,
  type NativeThemeSummary,
} from "../src/lib/nativeThemeResources";
import { parseNativeThemeDescriptorHint } from "../src/lib/themeResourceHint";
import { prepareThemeResources } from "../src/lib/themeAssetResources";
import { validateThemePackage, type CustomThemeReference } from "../src/lib/themePackage";
import { presentationProfiles } from "../src/lib/themePresentation";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), native: vi.fn(() => true) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../src/lib/native", () => ({ nativeAvailable: mocks.native }));

const encoder = new TextEncoder();
const packageValue = validateThemePackage(fixture)!;
const reference: CustomThemeReference = {
  id: packageValue.id,
  version: packageValue.version,
  digest: "b".repeat(64),
};

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const PLACEHOLDER = "aBcD01";
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff]);
const IMAGE_DIGEST = await sha256(IMAGE_BYTES);
const descriptorValue = {
  schema: 1,
  reference: { ...reference },
  validatorVersion: VALIDATOR_VERSION,
  package: structuredClone(packageValue),
  presentation: structuredClone(presentationProfiles.glass),
  css: `.deck{background:url("${PLACEHOLDER}")}`,
  urls: [{ placeholder: PLACEHOLDER, assetKey: "a0" }],
  assets: [{
    key: "a0", kind: "image", mime: "image/png", digest: IMAGE_DIGEST,
    bytes: IMAGE_BYTES.byteLength, width: 8, height: 8, license: "MIT",
  }],
  licenseText: "MIT\n",
};
const DESCRIPTOR_BYTES = encoder.encode(JSON.stringify(descriptorValue));
const DESCRIPTOR_DIGEST = await sha256(DESCRIPTOR_BYTES);
const DESCRIPTOR = parseThemeAssetDescriptorBytes(DESCRIPTOR_BYTES, reference)!;

const hint: NativeThemeDescriptorHint = {
  validatorVersion: VALIDATOR_VERSION,
  descriptorDigest: DESCRIPTOR_DIGEST,
  descriptorBytes: DESCRIPTOR_BYTES.byteLength,
};
const readyArchive: NativeThemeSummary = {
  package: packageValue, reference, format: "archive", availability: "ready",
  error: null, descriptorHint: hint,
};
const readyJson: NativeThemeSummary = {
  ...readyArchive, format: "json", descriptorHint: null,
};
const unavailable: NativeThemeSummary = {
  ...readyJson, availability: "unavailable", error: "The archive is unavailable.",
};
const row = (over: Partial<NativeThemeSummary> = {}): NativeThemeSummary => ({ ...readyJson, ...over });
const summaryOf = (themes: NativeThemeSummary[]): NativeThemeCatalogSummary => ({ themes, error: null });
const parse = (value: unknown) => parseThemeCatalogSummary(value);
const withId = (base: NativeThemeSummary, id: string, version: string): NativeThemeSummary => ({
  ...base,
  package: { ...base.package, id, version },
  reference: { ...base.reference, id, version },
});

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.native.mockReturnValue(true);
});

describe("theme catalog summary", () => {
  it("accepts ready JSON, ready archive with a hint, and unavailable rows", () => {
    const archiveRow = withId(readyArchive, "archive-theme", "1.0.0");
    const brokenRow = withId(unavailable, "broken-theme", "2.0.0");
    const catalog = parse(summaryOf([readyJson, archiveRow, brokenRow]));
    expect(catalog).toEqual({ themes: [readyJson, archiveRow, brokenRow], error: null });
    expect(parse(summaryOf([]))).toEqual({ themes: [], error: null });
  });

  it("rejects inexact or unbounded catalog shapes", () => {
    const base = summaryOf([readyJson]);
    expect(parse(null)).toBeNull();
    expect(parse([])).toBeNull();
    expect(parse({ ...base, extra: true })).toBeNull();
    expect(parse({ ...base, error: "boom" })).toBeNull();
    expect(parse({ themes: "no", error: null })).toBeNull();
    expect(parse(summaryOf(Array.from({ length: MAX_THEME_SUMMARIES + 1 }, () => readyJson)))).toBeNull();
    expect(parse({ ...base, padding: "x".repeat(MAX_THEME_SUMMARY_BYTES) })).toBeNull();
    expect(parse({ themes: [readyJson], error: null, padding: "x".repeat(MAX_THEME_SUMMARY_BYTES) })).toBeNull();
  });

  it("rejects duplicate id/version and duplicate references across formats", () => {
    expect(parse(summaryOf([readyJson, readyJson]))).toBeNull();
    expect(parse(summaryOf([readyJson, { ...readyArchive, format: "json", descriptorHint: null }]))).toBeNull();
    expect(parse(summaryOf([readyJson, { ...readyArchive, reference: { ...reference, digest: "c".repeat(64) } }]))).toBeNull();
    const other = { ...packageValue, id: "other-theme", version: "1.0.1" };
    const otherRow = row({ package: other, reference: { ...reference, id: other.id, version: other.version } });
    expect(parse(summaryOf([readyJson, otherRow]))).not.toBeNull();
  });

  it("rejects invalid packages, mismatched references, formats, and availability", () => {
    expect(parse(summaryOf([row({ package: { ...packageValue, name: 1 } as never })]))).toBeNull();
    expect(parse(summaryOf([row({ reference: { ...reference, digest: "A".repeat(64) } })]))).toBeNull();
    expect(parse(summaryOf([row({ reference: { ...reference, id: "other" } })]))).toBeNull();
    expect(parse(summaryOf([row({ reference: { ...reference, version: "9.9.9" } })]))).toBeNull();
    expect(parse(summaryOf([row({ format: "zip" as never })]))).toBeNull();
    expect(parse(summaryOf([row({ availability: "broken" as never })]))).toBeNull();
    expect(parse(summaryOf([row({ error: "unexpected" })]))).toBeNull();
  });

  it("requires a bounded plain-text error only for unavailable rows", () => {
    expect(parse(summaryOf([{ ...unavailable, error: null }]))).toBeNull();
    expect(parse(summaryOf([{ ...unavailable, error: "" }]))).toBeNull();
    expect(parse(summaryOf([{ ...unavailable, error: " padded " }]))).toBeNull();
    expect(parse(summaryOf([{ ...unavailable, error: "x".repeat(513) }]))).toBeNull();
    expect(parse(summaryOf([{ ...unavailable, error: "bad\u0000text" }]))).toBeNull();
    expect(parse(summaryOf([{ ...unavailable, error: "<b>bad</b>" }]))).not.toBeNull();
    expect(parse(summaryOf([{ ...unavailable, error: "x".repeat(512) }]))).not.toBeNull();
    expect(parse(summaryOf([{ ...unavailable, descriptorHint: hint }]))).toBeNull();
  });

  it("publishes an exact hint only for ready archives", () => {
    expect(parse(summaryOf([readyArchive]))).not.toBeNull();
    expect(parse(summaryOf([{ ...readyArchive, descriptorHint: null }]))).not.toBeNull();
    for (const bad of [
      { ...hint, extra: true },
      { ...hint, validatorVersion: "theme-assets-2" },
      { ...hint, descriptorDigest: "A".repeat(64) },
      { ...hint, descriptorDigest: "a".repeat(63) },
      { ...hint, descriptorBytes: 0 },
      { ...hint, descriptorBytes: 1.5 },
      { ...hint, descriptorBytes: MAX_THEME_DESCRIPTOR_BYTES + 1 },
    ]) {
      expect(parse(summaryOf([{ ...readyArchive, descriptorHint: bad as never }]))).toBeNull();
    }
    expect(parse(summaryOf([{ ...readyJson, descriptorHint: hint }]))).toBeNull();
  });

  it("exposes the strict shared hint parser independently of row readiness", () => {
    expect(parseNativeThemeDescriptorHint({ ...hint })).toEqual(hint);
    for (const bad of [null, {}, { ...hint, extra: true },
      { ...hint, validatorVersion: "theme-assets-2" },
      { ...hint, descriptorDigest: "A".repeat(64) },
      { ...hint, descriptorDigest: "a".repeat(63) },
      { ...hint, descriptorBytes: 0 },
      { ...hint, descriptorBytes: 1.5 },
      { ...hint, descriptorBytes: MAX_THEME_DESCRIPTOR_BYTES + 1 }]) {
      expect(parseNativeThemeDescriptorHint(bad)).toBeNull();
    }
  });

  it("lists through the native command and maps bad replies and failures", async () => {
    mocks.invoke.mockResolvedValue(summaryOf([readyArchive]));
    expect(await listNativeThemeSummary()).toEqual(summaryOf([readyArchive]));
    expect(mocks.invoke).toHaveBeenCalledWith("theme_catalog_summary", {});

    for (const bad of [null, {}, { themes: [readyArchive] }, summaryOf([{ ...readyJson, error: "x" }])]) {
      mocks.invoke.mockResolvedValue(bad);
      await expect(listNativeThemeSummary()).rejects.toMatchObject({ kind: "protocol" });
    }

    mocks.invoke.mockRejectedValue({ kind: "invalid_catalog", message: "Bad catalog." });
    await expect(listNativeThemeSummary()).rejects.toEqual({ kind: "invalid_catalog", message: "Bad catalog." });
    mocks.invoke.mockRejectedValue(new Error("boom"));
    await expect(listNativeThemeSummary()).rejects.toMatchObject({ kind: "io" });
    mocks.invoke.mockRejectedValue(new DOMException("stop", "AbortError"));
    await expect(listNativeThemeSummary()).rejects.toMatchObject({ name: "AbortError" });

    mocks.native.mockReturnValue(false);
    await expect(listNativeThemeSummary()).rejects.toMatchObject({ kind: "unavailable" });
    expect(mocks.invoke).toHaveBeenCalledTimes(8);
  });
});

describe("native theme descriptor", () => {
  it("fetches binary bytes and verifies the exact digest and reference", async () => {
    mocks.invoke.mockResolvedValue(Uint8Array.from(DESCRIPTOR_BYTES).buffer);
    expect(await loadNativeThemeDescriptor(readyArchive)).toEqual(DESCRIPTOR);
    expect(mocks.invoke).toHaveBeenCalledWith("theme_resource_descriptor", {
      reference: { ...reference },
      validatorVersion: VALIDATOR_VERSION,
      descriptorDigest: DESCRIPTOR_DIGEST,
    });

    mocks.invoke.mockResolvedValue(Uint8Array.from(DESCRIPTOR_BYTES));
    expect(await loadNativeThemeDescriptor(readyArchive)).toEqual(DESCRIPTOR);
  });

  it("refuses non-binary replies, wrong sizes, wrong digests, and foreign references", async () => {
    const badReplies = [
      Array.from(DESCRIPTOR_BYTES),
      new TextDecoder().decode(DESCRIPTOR_BYTES),
      { bytes: DESCRIPTOR_BYTES },
      new Uint8Array(DESCRIPTOR_BYTES.byteLength),
      new ArrayBuffer(MAX_THEME_DESCRIPTOR_BYTES + 1),
    ];
    for (const reply of badReplies) {
      mocks.invoke.mockResolvedValue(reply);
      await expect(loadNativeThemeDescriptor(readyArchive)).rejects.toMatchObject({ kind: "protocol" });
    }

    mocks.invoke.mockResolvedValue(Uint8Array.from(DESCRIPTOR_BYTES).buffer);
    const wrongSize = { ...readyArchive, descriptorHint: { ...hint, descriptorBytes: hint.descriptorBytes + 1 } };
    await expect(loadNativeThemeDescriptor(wrongSize)).rejects.toMatchObject({ kind: "protocol" });
    const wrongDigest = { ...readyArchive, descriptorHint: { ...hint, descriptorDigest: "c".repeat(64) } };
    await expect(loadNativeThemeDescriptor(wrongDigest)).rejects.toMatchObject({ kind: "protocol" });
  });

  it("rejects rows without a loadable archive hint before any IPC", async () => {
    for (const bad of [readyJson, unavailable, { ...readyArchive, descriptorHint: null },
      { ...readyArchive, descriptorHint: { ...hint, validatorVersion: "theme-assets-2" as never } },
      { ...readyArchive, descriptorHint: { ...hint, descriptorBytes: 0 } }]) {
      await expect(loadNativeThemeDescriptor(bad)).rejects.toMatchObject({ kind: "invalid_arguments" });
    }
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("honors aborts before and after the native call and sanitizes invoke errors", async () => {
    const aborted = new AbortController();
    aborted.abort();
    await expect(loadNativeThemeDescriptor(readyArchive, aborted.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.invoke).not.toHaveBeenCalled();

    mocks.invoke.mockRejectedValue({ kind: "not_found", message: "Gone." });
    await expect(loadNativeThemeDescriptor(readyArchive)).rejects.toEqual({ kind: "not_found", message: "Gone." });
    mocks.invoke.mockRejectedValue({ kind: "mystery", message: "Gone." });
    await expect(loadNativeThemeDescriptor(readyArchive)).rejects.toMatchObject({ kind: "io" });
    mocks.invoke.mockRejectedValue(new DOMException("stop", "AbortError"));
    await expect(loadNativeThemeDescriptor(readyArchive)).rejects.toMatchObject({ name: "AbortError" });

    const pending = new AbortController();
    let resolve!: (value: unknown) => void;
    mocks.invoke.mockReturnValue(new Promise((done) => { resolve = done; }));
    const loading = loadNativeThemeDescriptor(readyArchive, pending.signal);
    pending.abort();
    resolve(Uint8Array.from(DESCRIPTOR_BYTES).buffer);
    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("native theme asset loader", () => {
  let create: MockInstance<typeof URL.createObjectURL>;
  let revoke: MockInstance<typeof URL.revokeObjectURL>;

  beforeEach(() => {
    create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-asset");
    revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  });

  it("fetches only the pinned descriptor assets and feeds prepareThemeResources", async () => {
    const loader = createNativeThemeAssetLoader(readyArchive, DESCRIPTOR);
    mocks.invoke.mockResolvedValue(Uint8Array.from(IMAGE_BYTES).buffer);
    const asset = structuredClone(DESCRIPTOR.assets[0]);

    const prepared = await prepareThemeResources(DESCRIPTOR, loader, new AbortController().signal);
    expect(prepared.css).toContain('url("blob:test-asset")');
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("theme_resource_asset", {
      reference: { ...reference },
      validatorVersion: VALIDATOR_VERSION,
      descriptorDigest: DESCRIPTOR_DIGEST,
      assetKey: "a0",
    });
    expect(await (create.mock.calls[0][0] as Blob).arrayBuffer()).toEqual(IMAGE_BYTES.buffer);
    prepared.dispose();
    expect(revoke).toHaveBeenCalledWith("blob:test-asset");
    expect(asset).toEqual(DESCRIPTOR.assets[0]);
  });

  it("refuses forged asset metadata before any IPC", async () => {
    const loader = createNativeThemeAssetLoader(readyArchive, DESCRIPTOR);
    const asset = DESCRIPTOR.assets[0];
    for (const forged of [
      { ...asset, key: "a1" },
      { ...asset, digest: "c".repeat(64) },
      { ...asset, mime: "font/otf" as never },
      { ...asset, bytes: asset.bytes + 1 },
    ]) {
      await expect(loader(forged, new AbortController().signal)).rejects.toMatchObject({ kind: "invalid_arguments" });
    }
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("rejects descriptors that do not belong to the summary", () => {
    expect(() => createNativeThemeAssetLoader(readyJson, DESCRIPTOR)).toThrow();
    expect(() => createNativeThemeAssetLoader(
      { ...readyArchive, reference: { ...reference, digest: "c".repeat(64) } }, DESCRIPTOR,
    )).toThrow();
    expect(() => createNativeThemeAssetLoader(readyArchive, {
      ...DESCRIPTOR, validatorVersion: "theme-assets-2" as never,
    })).toThrow();
  });

  it("keeps the pinned identity after caller mutation", async () => {
    const summary = structuredClone(readyArchive);
    const descriptor = structuredClone(DESCRIPTOR);
    const loader = createNativeThemeAssetLoader(summary, descriptor);
    const asset = structuredClone(DESCRIPTOR.assets[0]);

    summary.reference.digest = "c".repeat(64);
    summary.descriptorHint!.descriptorDigest = "d".repeat(64);
    descriptor.reference.digest = "c".repeat(64);
    descriptor.assets[0].digest = "d".repeat(64);

    mocks.invoke.mockResolvedValue(Uint8Array.from(IMAGE_BYTES).buffer);
    expect(await loader(asset, new AbortController().signal)).toEqual(IMAGE_BYTES);
    expect(mocks.invoke).toHaveBeenCalledWith("theme_resource_asset", {
      reference: { ...reference },
      validatorVersion: VALIDATOR_VERSION,
      descriptorDigest: DESCRIPTOR_DIGEST,
      assetKey: "a0",
    });
  });

  it("checks declared lengths, ignores late bytes after abort, and sanitizes errors", async () => {
    const loader = createNativeThemeAssetLoader(readyArchive, DESCRIPTOR);
    const asset = DESCRIPTOR.assets[0];

    mocks.invoke.mockResolvedValue(Uint8Array.from(IMAGE_BYTES).buffer);
    await expect(loader(asset, new AbortController().signal)).resolves.toEqual(IMAGE_BYTES);

    mocks.invoke.mockResolvedValue(new Uint8Array(IMAGE_BYTES.byteLength + 1).buffer);
    await expect(loader(asset, new AbortController().signal)).rejects.toMatchObject({ kind: "protocol" });
    mocks.invoke.mockResolvedValue(Array.from(IMAGE_BYTES));
    await expect(loader(asset, new AbortController().signal)).rejects.toMatchObject({ kind: "protocol" });

    mocks.invoke.mockRejectedValue({ kind: "not_found", message: "Gone." });
    await expect(loader(asset, new AbortController().signal)).rejects.toEqual({ kind: "not_found", message: "Gone." });
    mocks.invoke.mockRejectedValue({ kind: "mystery", message: "Gone." });
    await expect(loader(asset, new AbortController().signal)).rejects.toMatchObject({ kind: "io" });

    mocks.invoke.mockReset();
    mocks.invoke.mockResolvedValue(Uint8Array.from(IMAGE_BYTES).buffer);
    const aborted = new AbortController();
    aborted.abort();
    await expect(loader(asset, aborted.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.invoke).not.toHaveBeenCalled();

    const controller = new AbortController();
    let resolve!: (value: unknown) => void;
    mocks.invoke.mockReturnValue(new Promise((done) => { resolve = done; }));
    const loading = loader(asset, controller.signal);
    controller.abort();
    resolve(Uint8Array.from(IMAGE_BYTES).buffer);
    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
  });
});
