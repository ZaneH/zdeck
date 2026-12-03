import type { CustomThemeReference, ThemePackage } from "./themePackage";
import { hasDuplicateKeys, validateCustomThemeReference, validateThemePackage } from "./themePackage";
import type { ThemePresentation } from "./themePresentation";
import { validateThemePresentation } from "./themePresentation";

/** Supported descriptor build constant. Any parser/serializer policy change must bump it. */
export const VALIDATOR_VERSION = "theme-assets-2";
/** Exact native serialized descriptor budget, checked before decoding. */
export const MAX_THEME_DESCRIPTOR_BYTES = 768 * 1024;
/** Native-prepared stylesheet budget; the CSS is never re-parsed or re-sanitized here. */
export const MAX_DESCRIPTOR_CSS_BYTES = 512 * 1024;
/** Whole license file budget, matched to the native archive reader. */
export const MAX_DESCRIPTOR_LICENSE_TEXT_BYTES = 16 * 1024;

const MAX_URLS = 256;
const MAX_ASSETS = 16;
const MAX_FONTS = 4;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const MAX_FONT_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_ASSET_BYTES = 32 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 4096;
const MAX_IMAGE_PIXELS = 4_194_304;
const MAX_TOTAL_PIXELS = 8_388_608;
const MAX_ASSET_LICENSE_BYTES = 80;

export interface ThemeAssetUrl {
  placeholder: string;
  assetKey: string;
}

export interface ThemeImageAsset {
  key: string;
  kind: "image";
  mime: "image/png";
  digest: string;
  bytes: number;
  width: number;
  height: number;
  license: string;
}

/** Fonts carry no dimensions: the native worker reports zero and omits both fields. */
export interface ThemeFontAsset {
  key: string;
  kind: "font";
  mime: "font/ttf" | "font/otf";
  digest: string;
  bytes: number;
  license: string;
}

export type ThemeAsset = ThemeImageAsset | ThemeFontAsset;

/** Strictly validated native render descriptor. The presentation keeps its branded type. */
export interface ValidatedThemeAssetDescriptor {
  schema: 1;
  reference: CustomThemeReference;
  validatorVersion: typeof VALIDATOR_VERSION;
  package: ThemePackage;
  presentation: ThemePresentation;
  css: string;
  urls: ThemeAssetUrl[];
  assets: ThemeAsset[];
  licenseText: string;
}

const TOP_KEYS = [
  "schema", "reference", "validatorVersion", "package", "presentation",
  "css", "urls", "assets", "licenseText",
] as const;
const URL_KEYS = ["placeholder", "assetKey"] as const;
const IMAGE_KEYS = ["key", "kind", "mime", "digest", "bytes", "width", "height", "license"] as const;
const FONT_KEYS = ["key", "kind", "mime", "digest", "bytes", "license"] as const;

const encoder = new TextEncoder();
const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const exact = (x: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(x).length === keys.length && keys.every((key) => Object.hasOwn(x, key));
const byteLength = (x: string) => encoder.encode(x).length;
const wellFormed = (x: string) => !Array.from(x).some((char) => {
  const point = char.codePointAt(0)!;
  return point >= 0xd800 && point <= 0xdfff;
});
const digestText = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const integer = (x: unknown, max: number): x is number =>
  typeof x === "number" && Number.isSafeInteger(x) && x >= 1 && x <= max;
// lightningcss hashes url() dependencies into base64url placeholders; this is that exact spelling.
const placeholderText = (x: unknown): x is string => typeof x === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(x);
const fontMime = (x: unknown): x is "font/ttf" | "font/otf" => x === "font/ttf" || x === "font/otf";
const boundedText = (x: unknown, max: number, required: boolean): x is string =>
  typeof x === "string" && wellFormed(x) && byteLength(x) <= max
  && (!required || x.length > 0) && !x.startsWith("\uFEFF") && !x.includes("\0");
const licenseText = (x: unknown): x is string =>
  typeof x === "string" && x.length > 0 && x.trim() === x
  && byteLength(x) <= MAX_ASSET_LICENSE_BYTES && !/\p{Cc}/u.test(x) && wellFormed(x);

/**
 * Pure strict parse of bounded descriptor bytes. Structural checks only: an expected descriptor
 * digest can be shape-checked here but is only proved by `verifyThemeAssetDescriptorBytes`.
 * The presentation is validated into its branded profile, so no raw cast exists.
 */
export function parseThemeAssetDescriptorBytes(
  input: Uint8Array,
  expectedReference: CustomThemeReference,
  expectedDescriptorDigest?: string,
): ValidatedThemeAssetDescriptor | null {
  if (!(input instanceof Uint8Array) || input.byteLength > MAX_THEME_DESCRIPTOR_BYTES) return null;
  const expected = validateCustomThemeReference(expectedReference);
  if (!expected) return null;
  if (expectedDescriptorDigest !== undefined && !digestText(expectedDescriptorDigest)) return null;
  if (input.byteLength >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf) return null;
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(input); } catch { return null; }
  if (text.includes("\0")) return null;
  let value: unknown;
  try { value = JSON.parse(text); } catch { return null; }
  return hasDuplicateKeys(text) ? null : validateDescriptor(value, expected);
}

/** Async companion: accepts the descriptor only after SHA-256 of these exact bytes matches. */
export async function verifyThemeAssetDescriptorBytes(
  input: Uint8Array,
  expectedReference: CustomThemeReference,
  expectedDescriptorDigest: string,
): Promise<ValidatedThemeAssetDescriptor | null> {
  if (!(input instanceof Uint8Array) || input.byteLength > MAX_THEME_DESCRIPTOR_BYTES) return null;
  // Parse and hash one owned snapshot, including when the caller supplies a shared/mutable view.
  const snapshot = Uint8Array.from(input);
  const descriptor = parseThemeAssetDescriptorBytes(snapshot, expectedReference, expectedDescriptorDigest);
  if (!descriptor) return null;
  try {
    const hash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", snapshot));
    const actual = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
    return actual === expectedDescriptorDigest ? descriptor : null;
  } catch {
    return null;
  }
}

function validateDescriptor(value: unknown, expected: CustomThemeReference): ValidatedThemeAssetDescriptor | null {
  if (!record(value) || !exact(value, TOP_KEYS) || value.schema !== 1
    || value.validatorVersion !== VALIDATOR_VERSION) return null;
  const reference = validateCustomThemeReference(value.reference);
  const packageValue = validateThemePackage(value.package);
  const presentation = validateThemePresentation(value.presentation);
  if (!reference || !packageValue || !presentation || packageValue.appearance.base !== "dark") return null;
  if (reference.id !== expected.id || reference.version !== expected.version
    || reference.digest !== expected.digest) return null;
  if (packageValue.id !== expected.id || packageValue.version !== expected.version) return null;

  const css = value.css;
  const license = value.licenseText;
  if (!boundedText(css, MAX_DESCRIPTOR_CSS_BYTES, false)
    || !boundedText(license, MAX_DESCRIPTOR_LICENSE_TEXT_BYTES, true)) return null;

  if (!Array.isArray(value.assets) || value.assets.length > MAX_ASSETS) return null;
  const assets: ThemeAsset[] = [];
  const keys = new Set<string>();
  let totalBytes = 0;
  let totalPixels = 0;
  let fonts = 0;
  for (const [index, entry] of value.assets.entries()) {
    if (!record(entry) || entry.key !== `a${index}` || !digestText(entry.digest) || !licenseText(entry.license)) {
      return null;
    }
    const key = entry.key;
    const digest = entry.digest;
    const declaredLicense = entry.license;
    const bytes = entry.bytes;
    if (entry.kind === "image") {
      if (!exact(entry, IMAGE_KEYS) || entry.mime !== "image/png"
        || !integer(bytes, MAX_IMAGE_BYTES)
        || !integer(entry.width, MAX_IMAGE_DIMENSION) || !integer(entry.height, MAX_IMAGE_DIMENSION)) {
        return null;
      }
      const pixels = entry.width * entry.height;
      if (pixels > MAX_IMAGE_PIXELS) return null;
      totalPixels += pixels;
      if (totalPixels > MAX_TOTAL_PIXELS) return null;
      totalBytes += bytes;
      assets.push({
        key, kind: "image", mime: "image/png", digest, bytes,
        width: entry.width, height: entry.height, license: declaredLicense,
      });
    } else if (entry.kind === "font") {
      const mime = entry.mime;
      fonts += 1;
      if (!exact(entry, FONT_KEYS) || !fontMime(mime)
        || !integer(bytes, MAX_FONT_BYTES)) return null;
      if (fonts > MAX_FONTS) return null;
      totalBytes += bytes;
      assets.push({ key, kind: "font", mime, digest, bytes, license: declaredLicense });
    } else {
      return null;
    }
    if (totalBytes > MAX_TOTAL_ASSET_BYTES || keys.has(key)) return null;
    keys.add(key);
  }

  if (!Array.isArray(value.urls) || value.urls.length > MAX_URLS) return null;
  const urls: ThemeAssetUrl[] = [];
  const placeholders = new Set<string>();
  for (const entry of value.urls) {
    if (!record(entry) || !exact(entry, URL_KEYS)) return null;
    const placeholder = entry.placeholder;
    const assetKey = entry.assetKey;
    if (!placeholderText(placeholder) || typeof assetKey !== "string"
      || !keys.has(assetKey) || placeholders.has(placeholder)) return null;
    placeholders.add(placeholder);
    urls.push({ placeholder, assetKey });
  }

  return {
    schema: 1,
    reference,
    validatorVersion: VALIDATOR_VERSION,
    package: packageValue,
    presentation,
    css,
    urls,
    assets,
    licenseText: license,
  };
}
