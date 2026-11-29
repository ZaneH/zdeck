import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { parseThemeSource } from "../src/lib/nativeTheme";
import { STYLE_ARCHIVE_PREFIX } from "../src/lib/styleThemeArchive";
import fixture from "./fixtures/theme-packages/midnight-maze.json";
import { VALIDATOR_VERSION } from "../src/lib/themeAssetDescriptor";
import type { InstalledTheme } from "../src/lib/nativeTheme";
import type { NativeThemeCatalogSummary, NativeThemeSummary } from "../src/lib/nativeThemeResources";
import {
  hydrateNativeThemeCatalog,
  hydrateRemoteThemeCatalog,
  installedThemeRows,
  isPreparedRuntimeTheme,
  pendingNativeThemeCatalog,
  pendingRemoteThemeCatalog,
} from "../src/lib/runtimeThemes";
import { validateThemePackage } from "../src/lib/themePackage";
import type { CustomThemeReference, ThemePackage } from "../src/lib/themePackage";
import type { NativeThemeDescriptorHint, PreparedThemeHint } from "../src/lib/themeResourceHint";
import { presentationProfiles } from "../src/lib/themePresentation";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), native: vi.fn(() => true), fetch: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("../src/lib/native", () => ({ nativeAvailable: mocks.native }));

const encoder = new TextEncoder();
const basePackage = validateThemePackage(fixture)!;
const cssA = ".deck{color:red}";
const cssB = ".deck{color:blue}";
const MISMATCH = "The theme resources do not match the installed theme.";

async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const pkg = (id: string, version: string, over: Partial<ThemePackage> = {}): ThemePackage =>
  validateThemePackage({ ...basePackage, id, version, ...over })!;
const ref = (id: string, version: string, digest: string): CustomThemeReference =>
  ({ id, version, digest });
const legacyRef = ref("legacy-theme", "1.0.0", "a".repeat(64));
const archiveRef = ref("archive-theme", "2.0.0", "b".repeat(64));
const brokenRef = ref("broken-theme", "3.0.0", "c".repeat(64));
const legacyPkg = pkg(legacyRef.id, legacyRef.version);
const archivePkg = pkg(archiveRef.id, archiveRef.version);
const brokenPkg = pkg(brokenRef.id, brokenRef.version);
const legacySource = JSON.stringify(legacyPkg);
const installedLegacy: InstalledTheme = { package: legacyPkg, reference: legacyRef, source: legacySource };

async function descriptorFixture(reference: CustomThemeReference, packageValue: ThemePackage, css: string) {
  const value = {
    schema: 1,
    reference: { ...reference },
    validatorVersion: VALIDATOR_VERSION,
    package: packageValue,
    presentation: structuredClone(presentationProfiles.glass),
    css,
    urls: [],
    assets: [],
    licenseText: "MIT\n",
  };
  const bytes = encoder.encode(JSON.stringify(value));
  const digest = await sha256(bytes);
  const hint: NativeThemeDescriptorHint = {
    validatorVersion: VALIDATOR_VERSION, descriptorDigest: digest, descriptorBytes: bytes.byteLength,
  };
  return { descriptorDigest: digest, descriptorBytes: bytes.byteLength, bytes, hint };
}

const descriptorA = await descriptorFixture(archiveRef, archivePkg, cssA);
const descriptorB = await descriptorFixture(archiveRef, archivePkg, cssB);
const mismatched = await descriptorFixture(
  archiveRef,
  pkg(archiveRef.id, archiveRef.version, { name: "Other Name" }),
  cssA,
);

const legacyRow: NativeThemeSummary = {
  package: legacyPkg, reference: legacyRef, format: "json", availability: "ready",
  error: null, descriptorHint: null,
};
const archiveRow = (hint = descriptorA.hint): NativeThemeSummary => ({
  package: archivePkg, reference: archiveRef, format: "archive", availability: "ready",
  error: null, descriptorHint: hint,
});
const brokenRow: NativeThemeSummary = {
  package: brokenPkg, reference: brokenRef, format: "json", availability: "unavailable",
  error: "The archive is unavailable.", descriptorHint: null,
};
const summaryOf = (...themes: NativeThemeSummary[]): NativeThemeCatalogSummary => ({ themes, error: null });

const descriptorReplies = new Map([
  [descriptorA.descriptorDigest, descriptorA.bytes],
  [descriptorB.descriptorDigest, descriptorB.bytes],
  [mismatched.descriptorDigest, mismatched.bytes],
]);
const sourceCalls = () => mocks.invoke.mock.calls.filter(([command]) => command === "theme_legacy_source");
const descriptorCalls = () => mocks.invoke.mock.calls.filter(([command]) => command === "theme_resource_descriptor");

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.native.mockReset();
  mocks.native.mockReturnValue(true);
  mocks.fetch.mockReset();
  vi.stubGlobal("fetch", mocks.fetch);
  mocks.invoke.mockImplementation(async (command: string, args: { descriptorDigest?: string }) => {
    if (command === "theme_legacy_source") return structuredClone(installedLegacy);
    if (command === "theme_resource_descriptor") return descriptorReplies.get(args.descriptorDigest ?? "");
    throw new Error(`unexpected command ${command}`);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function descriptorResponse(bytes: Uint8Array, status = 200): Response {
  return new Response(bytes as unknown as BodyInit, {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(bytes.byteLength),
    },
  });
}

const signal = () => new AbortController().signal;

describe("legacy adapter catalog", () => {
  it("maps an installed-theme list to ready native rows without inventing sources", () => {
    const rows = installedThemeRows([installedLegacy]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("ready");
    expect(rows[0]!.authority).toBe("native");
    expect(rows[0]!.theme).toEqual(installedLegacy);
    expect(mocks.invoke).not.toHaveBeenCalled();

    for (const bad of [
      [{ ...installedLegacy, package: pkg("other-theme", "9.0.0") }],
      [{ ...installedLegacy, source: 3 as unknown as string }],
      [installedLegacy, installedLegacy],
    ]) {
      try {
        installedThemeRows(bad as InstalledTheme[]);
        expect.unreachable();
      } catch (value) {
        expect(value).toMatchObject({ kind: "invalid_arguments" });
      }
    }
  });
});

describe("native runtime catalog", () => {
  it("serializes descriptor loads instead of exhausting resource-read slots", async () => {
    const secondReference = ref("second-prepared", "1.0.0", "d".repeat(64));
    const secondPackage = pkg(secondReference.id, secondReference.version);
    const second = await descriptorFixture(secondReference, secondPackage, cssA);
    let inFlight = 0;
    let peak = 0;
    mocks.invoke.mockImplementation(async (command: string, args: { descriptorDigest: string }) => {
      expect(command).toBe("theme_resource_descriptor");
      inFlight++;
      peak = Math.max(peak, inFlight);
      await Promise.resolve();
      await Promise.resolve();
      inFlight--;
      return args.descriptorDigest === descriptorA.descriptorDigest ? descriptorA.bytes : second.bytes;
    });
    const rows = await hydrateNativeThemeCatalog(summaryOf(archiveRow(), {
      package: secondPackage, reference: secondReference, format: "archive", availability: "ready", error: null, descriptorHint: second.hint,
    }), signal());
    expect(rows.map((row) => row.status)).toEqual(["ready", "ready"]);
    expect(peak).toBe(1);
  });
  it("hydrates and caches hintless schema-2 Terminal archives through exact legacy reads", async () => {
    const zip = readFileSync(new URL("../packages/themes/terminal.zdeck-theme.zip", import.meta.url));
    const source = STYLE_ARCHIVE_PREFIX + zip.toString("base64");
    const parsed = parseThemeSource(source)!;
    const reference = { id: parsed.package.id, version: parsed.package.version, digest: await sha256(zip) };
    const installed = { ...parsed, reference };
    mocks.invoke.mockResolvedValueOnce({ package: installed.package, reference, source });
    const summary = summaryOf({ package: installed.package, reference, format: "archive", availability: "ready", error: null, descriptorHint: null });
    const rows = await hydrateNativeThemeCatalog(summary, signal());
    expect(rows[0].status).toBe("ready");
    expect(rows[0].theme).toEqual(installed);
    expect(sourceCalls()[0]).toEqual(["theme_legacy_source", { reference }]);
    expect(descriptorCalls()).toHaveLength(0);
    const cached = await hydrateNativeThemeCatalog(summary, signal(), rows);
    expect(cached[0]).toBe(rows[0]);
    expect(sourceCalls()).toHaveLength(1);
  });
  it("hydrates legacy, prepared and unavailable rows without inventing sources", async () => {
    const summary = summaryOf(legacyRow, archiveRow(), brokenRow);
    const pending = pendingNativeThemeCatalog(summary);
    expect(pending.map((row) => row.status)).toEqual(["pending", "pending", "unavailable"]);
    expect(pending[2]!.package).toEqual(brokenPkg);
    expect(pending[2]!.error).toBe("The archive is unavailable.");
    expect(mocks.invoke).not.toHaveBeenCalled();

    const rows = await hydrateNativeThemeCatalog(summary, signal());
    expect(rows.map((row) => row.status)).toEqual(["ready", "ready", "unavailable"]);

    const legacy = rows[0]!.theme!;
    expect(isPreparedRuntimeTheme(legacy)).toBe(false);
    expect(legacy.reference).toEqual(legacyRef);
    expect(legacy.package).toEqual(legacyPkg);
    expect((legacy as InstalledTheme).source).toBe(legacySource);

    const prepared = rows[1]!.theme!;
    expect(isPreparedRuntimeTheme(prepared)).toBe(true);
    if (isPreparedRuntimeTheme(prepared)) {
      expect(prepared.descriptor.css).toBe(cssA);
      expect(prepared.reference).toEqual(archiveRef);
      expect(prepared.package).toEqual(archivePkg);
      expect(typeof prepared.load).toBe("function");
    }

    expect(rows[2]!.theme).toBeNull();
    expect(rows[2]!.package).toEqual(brokenPkg);

    expect(sourceCalls()).toHaveLength(1);
    expect(sourceCalls()[0]![1]).toEqual({ reference: { ...legacyRef } });
    expect(descriptorCalls()).toHaveLength(1);
    expect(descriptorCalls()[0]![1]).toMatchObject({
      reference: { ...archiveRef },
      validatorVersion: VALIDATOR_VERSION,
      descriptorDigest: descriptorA.descriptorDigest,
    });
  });

  it("keeps per-row failures visible with trusted messages only", async () => {
    mocks.invoke.mockImplementation(async (command: string, args: { reference?: CustomThemeReference }) => {
      if (command === "theme_legacy_source" && args.reference?.id === legacyRef.id) {
        throw { kind: "io", message: "The theme catalog could not be read." };
      }
      if (command === "theme_legacy_source") throw new Error("secret /tmp/cookie");
      if (command === "theme_resource_descriptor") return new Uint8Array([1, 2, 3]);
      throw new Error("unexpected");
    });
    const unsafeRow: NativeThemeSummary = {
      package: pkg("other-theme", "4.0.0"), reference: ref("other-theme", "4.0.0", "d".repeat(64)),
      format: "json", availability: "ready", error: null, descriptorHint: null,
    };
    const rows = await hydrateNativeThemeCatalog(summaryOf(legacyRow, archiveRow(), unsafeRow, brokenRow), signal());
    expect(rows.map((row) => row.status)).toEqual(["unavailable", "unavailable", "unavailable", "unavailable"]);
    expect(rows[0]!.error).toBe("The theme catalog could not be read.");
    expect(rows[1]!.error).toBe("The native theme response was invalid.");
    expect(rows[2]!.error).toBe("The theme catalog could not be read or written.");
    expect(rows[3]!.error).toBe("The archive is unavailable.");
    for (const row of rows) {
      expect(row.theme).toBeNull();
      expect(row.error).not.toContain("secret");
    }
  });

  it("refuses a descriptor whose package differs from the native summary", async () => {
    const summary = summaryOf({ ...archiveRow(mismatched.hint), package: archivePkg });
    const rows = await hydrateNativeThemeCatalog(summary, signal());
    expect(rows[0]!.status).toBe("unavailable");
    expect(rows[0]!.error).toBe(MISMATCH);
    expect(rows[0]!.theme).toBeNull();
    expect(rows[0]!.package).toEqual(archivePkg);
  });

  it("reuses ready rows only for unchanged hints and drops them when the summary turns unavailable", async () => {
    const first = await hydrateNativeThemeCatalog(summaryOf(legacyRow, archiveRow()), signal());
    const calls = mocks.invoke.mock.calls.length;

    const second = await hydrateNativeThemeCatalog(summaryOf(legacyRow, archiveRow()), signal(), first);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
    expect(second[1]!.theme).toBe(first[1]!.theme);
    expect(mocks.invoke.mock.calls.length).toBe(calls);

    const replaced = await hydrateNativeThemeCatalog(summaryOf(legacyRow, archiveRow(descriptorB.hint)), signal(), second);
    expect(replaced[1]).not.toBe(first[1]);
    expect(replaced[1]!.theme).not.toBe(first[1]!.theme);
    expect(isPreparedRuntimeTheme(replaced[1]!.theme!) && replaced[1]!.theme!.descriptor.css).toBe(cssB);
    expect(mocks.invoke.mock.calls.length).toBe(calls + 1);

    const invalidated = await hydrateNativeThemeCatalog(
      summaryOf(legacyRow, { ...archiveRow(), availability: "unavailable", error: "Now gone.", descriptorHint: null }),
      signal(),
      replaced,
    );
    expect(invalidated[0]).toBe(replaced[0]);
    expect(invalidated[1]!.status).toBe("unavailable");
    expect(invalidated[1]!.theme).toBeNull();
    expect(invalidated[1]!.package).toEqual(archivePkg);
    expect(mocks.invoke.mock.calls.length).toBe(calls + 1);
  });

  it("pins the summary before awaiting a load", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mocks.invoke.mockImplementation(async () => { await gate; return structuredClone(installedLegacy); });
    const summary = summaryOf(structuredClone(legacyRow));
    const running = hydrateNativeThemeCatalog(summary, signal());
    // The summary is parsed synchronously before the first await.
    summary.themes[0]!.reference.digest = "9".repeat(64);
    summary.themes[0]!.package.name = "Mutated";
    release();
    const rows = await running;
    expect(rows[0]!.status).toBe("ready");
    expect(rows[0]!.reference).toEqual(legacyRef);
    expect(rows[0]!.theme!.package).toEqual(legacyPkg);
    expect(sourceCalls()[0]![1]).toEqual({ reference: { ...legacyRef } });
  });

  it("rejects pre-aborted and mid-load calls without fabricating rows", async () => {
    const pre = new AbortController();
    pre.abort();
    await expect(hydrateNativeThemeCatalog(summaryOf(legacyRow), pre.signal))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.invoke).not.toHaveBeenCalled();

    const mid = new AbortController();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mocks.invoke.mockImplementation(async () => { await gate; return structuredClone(installedLegacy); });
    const running = hydrateNativeThemeCatalog(summaryOf(legacyRow), mid.signal);
    mid.abort();
    release();
    await expect(running).rejects.toMatchObject({ name: "AbortError" });
  });

  it("rejects invalid native input before any invoke", async () => {
    await expect(hydrateNativeThemeCatalog({ themes: [legacyRow], error: null, extra: true } as never, signal()))
      .rejects.toMatchObject({ kind: "invalid_arguments" });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe("remote runtime catalog", () => {
  const hints = (hint = descriptorA.hint): PreparedThemeHint[] => [{ reference: archiveRef, descriptorHint: hint }];

  it("hydrates legacy and hinted rows through same-origin clients only", async () => {
    mocks.fetch.mockResolvedValue(descriptorResponse(descriptorA.bytes));
    const pending = pendingRemoteThemeCatalog([installedLegacy], hints());
    expect(pending.map((row) => row.status)).toEqual(["ready", "pending"]);
    expect(pending[1]!.package).toBeNull();
    expect(mocks.fetch).not.toHaveBeenCalled();

    const rows = await hydrateRemoteThemeCatalog([installedLegacy], hints(), signal());
    expect(rows.map((row) => row.status)).toEqual(["ready", "ready"]);
    expect(rows[0]!.theme).toMatchObject({ reference: legacyRef, source: legacySource });
    expect(rows[1]!.package).toEqual(archivePkg);
    expect(isPreparedRuntimeTheme(rows[1]!.theme!) && rows[1]!.theme!.descriptor.css).toBe(cssA);
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(mocks.fetch.mock.calls[0]![0]).toBe(
      `/api/v1/theme-resources/${archiveRef.id}/${archiveRef.version}/${archiveRef.digest}`
      + `/${VALIDATOR_VERSION}/${descriptorA.descriptorDigest}/descriptor`,
    );
  });

  it("does not retain a prepared row when the hint changes or disappears, nor a legacy row when its source changes", async () => {
    const first = await hydrateRemoteThemeCatalog([installedLegacy], hints(), signal());
    expect(mocks.fetch).toHaveBeenCalledTimes(1);

    mocks.fetch.mockResolvedValueOnce(descriptorResponse(descriptorB.bytes));
    const changed = await hydrateRemoteThemeCatalog([installedLegacy], hints(descriptorB.hint), signal(), first);
    expect(changed[0]).toBe(first[0]);
    expect(changed[1]!.theme).not.toBe(first[1]!.theme);
    expect(isPreparedRuntimeTheme(changed[1]!.theme!) && changed[1]!.theme!.descriptor.css).toBe(cssB);
    expect(changed[1]!.theme).not.toBe(first[1]!.theme);

    const removed = await hydrateRemoteThemeCatalog(
      [installedLegacy],
      [],
      signal(),
      changed,
    );
    expect(removed.map((row) => row.reference)).toEqual([legacyRef]);
    expect(removed[0]).toBe(changed[0]);

    const otherSource = JSON.stringify(legacyPkg, null, 2);
    const sourceChanged = await hydrateRemoteThemeCatalog(
      [{ ...installedLegacy, source: otherSource }],
      [],
      signal(),
      removed,
    );
    expect(sourceChanged[0]).not.toBe(removed[0]);
    expect(isPreparedRuntimeTheme(sourceChanged[0]!.theme!)).toBe(false);
    expect((sourceChanged[0]!.theme as InstalledTheme).source).toBe(otherSource);
  });

  it("invalidates an old row when the hint byte count or digest changes", async () => {
    mocks.fetch.mockResolvedValue(descriptorResponse(descriptorA.bytes));
    const first = await hydrateRemoteThemeCatalog([], hints(), signal());
    expect(first[0]!.status).toBe("ready");

    mocks.fetch.mockResolvedValueOnce(descriptorResponse(descriptorA.bytes));
    const byteCountChanged = await hydrateRemoteThemeCatalog(
      [],
      hints({ ...descriptorA.hint, descriptorBytes: descriptorA.hint.descriptorBytes + 1 }),
      signal(),
      first,
    );
    expect(byteCountChanged[0]).not.toBe(first[0]);
    expect(byteCountChanged[0]!.status).toBe("unavailable");
    expect(mocks.fetch).toHaveBeenCalledTimes(2);

    mocks.fetch.mockResolvedValueOnce(descriptorResponse(descriptorB.bytes));
    const digestChanged = await hydrateRemoteThemeCatalog(
      [],
      hints({ ...descriptorB.hint }),
      signal(),
      first,
    );
    expect(digestChanged[0]!.status).toBe("ready");
    expect(isPreparedRuntimeTheme(digestChanged[0]!.theme!) && digestChanged[0]!.theme!.descriptor.css).toBe(cssB);
  });

  it("pins hints before awaiting a remote descriptor request", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    mocks.fetch.mockImplementation(async () => { await gate; return descriptorResponse(descriptorA.bytes); });
    const remoteHints = hints();
    const running = hydrateRemoteThemeCatalog([], remoteHints, signal());
    remoteHints[0]!.reference = { ...archiveRef, digest: "9".repeat(64) };
    remoteHints[0]!.descriptorHint = { ...descriptorB.hint };
    release();
    const rows = await running;
    expect(rows[0]!.status).toBe("ready");
    expect(rows[0]!.reference).toEqual(archiveRef);
    expect(rows[0]!.descriptorHint).toEqual(descriptorA.hint);
    expect(mocks.fetch.mock.calls[0]![0]).toContain(descriptorA.descriptorDigest);
  });

  it("never reuses a native row for a remote hint", async () => {
    const nativeRows = await hydrateNativeThemeCatalog(summaryOf(archiveRow()), signal());
    expect(nativeRows[0]!.authority).toBe("native");
    mocks.fetch.mockResolvedValueOnce(descriptorResponse(descriptorA.bytes));
    const remoteRows = await hydrateRemoteThemeCatalog([], hints(), signal(), nativeRows);
    expect(mocks.fetch).toHaveBeenCalledTimes(1);
    expect(remoteRows[0]!.authority).toBe("remote");
    expect(remoteRows[0]!.theme).not.toBe(nativeRows[0]!.theme);
  });

  it("keeps a visible per-row error without throwing the catalog", async () => {
    mocks.fetch.mockResolvedValueOnce(descriptorResponse(new Uint8Array([1]), 403));
    const rows = await hydrateRemoteThemeCatalog([installedLegacy], hints(), signal());
    expect(rows[0]!.status).toBe("ready");
    expect(rows[1]!.status).toBe("unavailable");
    expect(rows[1]!.theme).toBeNull();
    expect(rows[1]!.error).toBe("This device is not authorized to load theme resources.");

    mocks.fetch.mockReset();
    mocks.fetch.mockRejectedValueOnce(new TypeError("Failed to fetch https://example.test/?cookie=x"));
    const failed = await hydrateRemoteThemeCatalog([], hints(), signal());
    expect(failed[0]!.status).toBe("unavailable");
    expect(failed[0]!.error).toBe("Theme resources are not available from the desktop.");
    expect(failed[0]!.error).not.toContain("cookie");
  });

  it("rejects invalid or duplicate remote input before any fetch", async () => {
    await expect(hydrateRemoteThemeCatalog([installedLegacy, installedLegacy], [], signal()))
      .rejects.toMatchObject({ kind: "invalid_arguments" });
    await expect(hydrateRemoteThemeCatalog([], [{ reference: archiveRef, descriptorHint: { ...descriptorA.hint, descriptorBytes: 0 } }], signal()))
      .rejects.toMatchObject({ kind: "invalid_arguments" });
    expect(mocks.fetch).not.toHaveBeenCalled();
  });
});
