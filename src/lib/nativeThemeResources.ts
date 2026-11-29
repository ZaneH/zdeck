import { invoke } from "@tauri-apps/api/core";
import { nativeThemeAvailable, toThemeError } from "./nativeTheme";
import type { ThemeError } from "./nativeTheme";
import {
  MAX_THEME_DESCRIPTOR_BYTES,
  VALIDATOR_VERSION,
  verifyThemeAssetDescriptorBytes,
} from "./themeAssetDescriptor";
import type { ThemeAsset, ValidatedThemeAssetDescriptor } from "./themeAssetDescriptor";
import type { ThemeAssetLoader } from "./themeAssetResources";
import { validateCustomThemeReference, validateThemePackage } from "./themePackage";
import type { CustomThemeReference, ThemePackage } from "./themePackage";

/** Native serialized catalog budget, checked before any row is trusted. */
export const MAX_THEME_SUMMARY_BYTES = 128 * 1024;
/** Native installed-theme budget, matching the catalog limit. */
export const MAX_THEME_SUMMARIES = 16;
/** One row's sanitized native error text. */
export const MAX_THEME_SUMMARY_ERROR_BYTES = 512;

export interface NativeThemeDescriptorHint {
  validatorVersion: typeof VALIDATOR_VERSION;
  descriptorDigest: string;
  descriptorBytes: number;
}

/** One bounded installed-theme row. Never carries source or asset bytes. */
export interface NativeThemeSummary {
  package: ThemePackage;
  reference: CustomThemeReference;
  format: "json" | "archive";
  availability: "ready" | "unavailable";
  error: string | null;
  descriptorHint: NativeThemeDescriptorHint | null;
}

export interface NativeThemeCatalogSummary {
  themes: NativeThemeSummary[];
  error: null;
}

const SUMMARY_KEYS = ["package", "reference", "format", "availability", "error", "descriptorHint"] as const;
const HINT_KEYS = ["validatorVersion", "descriptorDigest", "descriptorBytes"] as const;

const encoder = new TextEncoder();
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const byteLength = (value: string) => encoder.encode(value).length;
const wellFormed = (value: string) => !Array.from(value).some((char) => {
  const point = char.codePointAt(0)!;
  return point >= 0xd800 && point <= 0xdfff;
});
const digestText = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const errorText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.trim() === value
  && byteLength(value) <= MAX_THEME_SUMMARY_ERROR_BYTES
  && !/[\p{Cc}\p{Cf}]/u.test(value) && wellFormed(value);

const unavailable = (): ThemeError => ({
  kind: "unavailable",
  message: "The native theme catalog is only available in the desktop app.",
});
const protocol = (): ThemeError => ({
  kind: "protocol",
  message: "The native theme response was invalid.",
});
const unusable = (): ThemeError => ({
  kind: "invalid_arguments",
  message: "This theme has no usable native resources.",
});

const isAbort = (value: unknown) => record(value) && value.name === "AbortError";
const active = (signal?: AbortSignal) => {
  if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError");
};

/** Normalize anything thrown by `invoke` into a typed theme error; aborts stay aborts. */
async function invokeNative(command: string, args: Record<string, unknown> = {}): Promise<unknown> {
  if (!nativeThemeAvailable()) throw unavailable();
  try {
    return await invoke<unknown>(command, args);
  } catch (error) {
    if (isAbort(error)) throw error;
    throw toThemeError(error);
  }
}

function parseHint(value: unknown, format: "json" | "archive", ready: boolean): NativeThemeDescriptorHint | null | undefined {
  if (value === null) return null;
  // Only a ready archive row may publish a usable descriptor hint.
  if (!ready || format !== "archive" || !record(value) || !exact(value, HINT_KEYS)) return undefined;
  const { validatorVersion, descriptorDigest, descriptorBytes } = value;
  if (validatorVersion !== VALIDATOR_VERSION || !digestText(descriptorDigest)
    || typeof descriptorBytes !== "number" || !Number.isSafeInteger(descriptorBytes)
    || descriptorBytes < 1 || descriptorBytes > MAX_THEME_DESCRIPTOR_BYTES) return undefined;
  return { validatorVersion: VALIDATOR_VERSION, descriptorDigest, descriptorBytes };
}

function parseSummary(value: unknown): NativeThemeSummary | null {
  if (!record(value) || !exact(value, SUMMARY_KEYS)) return null;
  const packageValue = validateThemePackage(value.package);
  const reference = validateCustomThemeReference(value.reference);
  if (!packageValue || !reference) return null;
  // The reference is the exact identity of the validated package.
  if (packageValue.id !== reference.id || packageValue.version !== reference.version) return null;
  const format = value.format;
  if (format !== "json" && format !== "archive") return null;
  const availability = value.availability;
  if (availability === "ready") {
    if (value.error !== null) return null;
    const hint = parseHint(value.descriptorHint, format, true);
    if (hint === undefined) return null;
    return { package: packageValue, reference, format, availability, error: null, descriptorHint: hint };
  }
  if (availability !== "unavailable") return null;
  if (value.descriptorHint !== null || !errorText(value.error)) return null;
  return { package: packageValue, reference, format, availability, error: value.error, descriptorHint: null };
}

/**
 * Strict parse of `theme_catalog_summary`. Bounds are checked on the serialized shape, and
 * duplicate id/version or reference rows are refused. Errors are bounded plain text only.
 */
export function parseThemeCatalogSummary(value: unknown): NativeThemeCatalogSummary | null {
  if (!record(value) || !exact(value, ["themes", "error"]) || value.error !== null) return null;
  if (!Array.isArray(value.themes) || value.themes.length > MAX_THEME_SUMMARIES) return null;
  try {
    if (byteLength(JSON.stringify(value)) > MAX_THEME_SUMMARY_BYTES) return null;
  } catch {
    return null;
  }
  const themes: NativeThemeSummary[] = [];
  const identities = new Set<string>();
  const references = new Set<string>();
  for (const entry of value.themes) {
    const theme = parseSummary(entry);
    if (!theme) return null;
    const identity = `${theme.reference.id}\0${theme.reference.version}`;
    const reference = `${identity}\0${theme.reference.digest}`;
    if (identities.has(identity) || references.has(reference)) return null;
    identities.add(identity);
    references.add(reference);
    themes.push(theme);
  }
  return { themes, error: null };
}

/** The exact pinned identity and hint for a loadable row, or null. */
function pinnedHint(summary: NativeThemeSummary): { reference: CustomThemeReference; hint: NativeThemeDescriptorHint } | null {
  if (summary.availability !== "ready" || summary.format !== "archive") return null;
  const reference = validateCustomThemeReference(summary.reference);
  const hint = summary.descriptorHint;
  if (!reference || !hint || hint.validatorVersion !== VALIDATOR_VERSION
    || !digestText(hint.descriptorDigest) || !Number.isSafeInteger(hint.descriptorBytes)
    || hint.descriptorBytes < 1 || hint.descriptorBytes > MAX_THEME_DESCRIPTOR_BYTES) return null;
  return { reference: { ...reference }, hint: { ...hint } };
}

/**
 * Owned binary copy of a native IPC payload. Only ArrayBuffer/Uint8Array are accepted, and the
 * size is bounded before the copy; JSON number arrays and CSS text are never treated as bytes.
 * Tauri's macOS postMessage fallback can return number arrays; that transport fails visibly
 * rather than silently weakening this binary contract. Native WebView transport tests are pending.
 */
function copyBinary(value: unknown, max: number): Uint8Array | null {
  if (value instanceof ArrayBuffer) return value.byteLength > max ? null : new Uint8Array(value.slice(0));
  if (value instanceof Uint8Array) return value.byteLength > max ? null : Uint8Array.from(value);
  return null;
}

/** Fetches and verifies the exact descriptor the hint names. Aborts never fall back to CSS. */
export async function loadNativeThemeDescriptor(
  summary: NativeThemeSummary,
  signal?: AbortSignal,
): Promise<ValidatedThemeAssetDescriptor> {
  const pinned = pinnedHint(summary);
  if (!pinned) throw unusable();
  active(signal);
  const value = await invokeNative("theme_resource_descriptor", {
    reference: { ...pinned.reference },
    validatorVersion: pinned.hint.validatorVersion,
    descriptorDigest: pinned.hint.descriptorDigest,
  });
  active(signal);
  const bytes = copyBinary(value, MAX_THEME_DESCRIPTOR_BYTES);
  if (!bytes || bytes.byteLength !== pinned.hint.descriptorBytes) throw protocol();
  const descriptor = await verifyThemeAssetDescriptorBytes(
    bytes,
    { ...pinned.reference },
    pinned.hint.descriptorDigest,
  );
  active(signal);
  if (!descriptor || descriptor.validatorVersion !== pinned.hint.validatorVersion) throw protocol();
  return descriptor;
}

/**
 * Caller-owned strict catalog fetch. A malformed native reply is a protocol error, never a
 * silently empty catalog.
 */
export async function listNativeThemeSummary(): Promise<NativeThemeCatalogSummary> {
  const summary = parseThemeCatalogSummary(await invokeNative("theme_catalog_summary"));
  if (!summary) throw protocol();
  return summary;
}

interface PinnedAsset {
  digest: string;
  mime: string;
  bytes: number;
}

/**
 * Pins the exact reference, hint and per-asset metadata of one validated descriptor. The loader
 * fetches only those declared keys, checks the declared length, and leaves SHA-256 to
 * `prepareThemeResources`, which hashes each payload exactly once.
 */
export function createNativeThemeAssetLoader(
  summary: NativeThemeSummary,
  descriptor: ValidatedThemeAssetDescriptor,
): ThemeAssetLoader {
  const pinned = pinnedHint(summary);
  const reference = validateCustomThemeReference(descriptor.reference);
  if (!pinned || !reference
    || reference.id !== pinned.reference.id
    || reference.version !== pinned.reference.version
    || reference.digest !== pinned.reference.digest
    || descriptor.validatorVersion !== pinned.hint.validatorVersion) throw unusable();

  const assets = new Map<string, PinnedAsset>();
  for (const asset of descriptor.assets) {
    if (assets.has(asset.key)) throw unusable();
    assets.set(asset.key, Object.freeze({ digest: asset.digest, mime: asset.mime, bytes: asset.bytes }));
  }

  // Immutable clones: a later caller mutation of the summary or descriptor cannot widen the fetch.
  const identity = { ...pinned.reference };
  const hint = { ...pinned.hint };

  return async (asset: ThemeAsset, signal: AbortSignal): Promise<Uint8Array> => {
    const known = assets.get(asset?.key);
    if (!known || asset.digest !== known.digest || asset.mime !== known.mime || asset.bytes !== known.bytes) {
      throw unusable();
    }
    active(signal);
    const value = await invokeNative("theme_resource_asset", {
      reference: { ...identity },
      validatorVersion: hint.validatorVersion,
      descriptorDigest: hint.descriptorDigest,
      assetKey: asset.key,
    });
    // The native invoke cannot be aborted; late bytes are ignored rather than delivered.
    active(signal);
    const bytes = copyBinary(value, known.bytes);
    if (!bytes || bytes.byteLength !== known.bytes) throw protocol();
    return bytes;
  };
}
