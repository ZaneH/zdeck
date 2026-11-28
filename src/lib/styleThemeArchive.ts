import { unzipSync, zipSync } from "fflate";
import {
  MAX_THEME_PACKAGE_BYTES,
  hasDuplicateKeys,
  parseThemePackageBytes,
  validateThemePackage,
} from "./themePackage";
import { presentationProfiles, validateThemePresentation } from "./themePresentation";
import type { ThemePackage } from "./themePackage";
import type { ThemePresentation } from "./themePresentation";

/**
 * Structural reader for a theme source string. It bounds and walks the ZIP container, then
 * decodes exactly three UTF-8 files and validates the schema-2 manifest with the same strict
 * validators used elsewhere. It is not a CSS/AST sanitizer and never executes or fetches
 * anything: the native host's whole-archive digest and validation remain the trust gate, and
 * the frame CSP blocks dynamic resources.
 */
export const PREFIX = "zdeck-archive:";
export const STYLE_ARCHIVE_PREFIX = PREFIX;
export const MAX_STYLE_ARCHIVE_BYTES = 64 * 1024;
export const MAX_STYLE_SOURCE_BYTES = PREFIX.length + Math.ceil(MAX_STYLE_ARCHIVE_BYTES / 3) * 4;

/** Declared root files and per-file ceilings, checked from metadata before any entry is decoded. */
const FILES = [
  ["manifest.json", 16 * 1024],
  ["surface.css", 32 * 1024],
  ["LICENSE.txt", 16 * 1024],
] as const;

export interface StyleThemeSource {
  package: ThemePackage;
  css: string;
  presentation: ThemePresentation;
  /** Whole ZIP bytes for an archive source; exact legacy JSON bytes otherwise. */
  bytes: Uint8Array;
  source: string;
}

const MANIFEST_KEYS = ["schema", "kind", "fallback", "presentation", "stylesheet", "license", "assets"] as const;
const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const exact = (x: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(x).length === keys.length && keys.every((key) => Object.hasOwn(x, key));
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });
const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const sig = (b: Uint8Array, o: number, value: string) =>
  o >= 0 && o + 4 <= b.length && String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]) === value;

/** Canonical standard base64 only: no whitespace, URL alphabet or padding drift. */
function decodeBase64(text: string): Uint8Array | null {
  if (text.length === 0 || text.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) return null;
  if (text.length > MAX_STYLE_SOURCE_BYTES - PREFIX.length) return null;
  let binary: string;
  try { binary = atob(text); } catch { return null; }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes.byteLength > MAX_STYLE_ARCHIVE_BYTES || btoa(binary) !== text ? null : bytes;
}

/** ZIP bytes for an archive source, or the bounded UTF-8 bytes of a schema-1 JSON source. */
export function decodeThemeSourceBytes(source: unknown): Uint8Array | null {
  if (typeof source !== "string") return null;
  if (source.startsWith(PREFIX)) return decodeBase64(source.slice(PREFIX.length));
  const bytes = encoder.encode(source);
  return bytes.byteLength > MAX_THEME_PACKAGE_BYTES ? null : bytes;
}

function readText(bytes: Uint8Array): string | null {
  if ((bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) || bytes.includes(0)) return null;
  try { return decoder.decode(bytes); } catch { return null; }
}

interface Entry {
  name: string;
  flags: number;
  crc: number;
  size: number;
  offset: number;
}

/** Bounded structural preflight: ordinary comment-free ZIP32, stored entries, no extras or aliases. */
function preflight(bytes: Uint8Array): Entry[] | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength > MAX_STYLE_ARCHIVE_BYTES || bytes.byteLength < 22) return null;
  const end = bytes.byteLength - 22;
  if (!sig(bytes, end, "PK\x05\x06") || u16(bytes, end + 4) !== 0 || u16(bytes, end + 6) !== 0
    || u16(bytes, end + 8) !== 3 || u16(bytes, end + 10) !== 3 || u16(bytes, end + 20) !== 0) return null;
  const size = u32(bytes, end + 12);
  const start = u32(bytes, end + 16);
  if (size === 0 || start + size !== end) return null;

  const entries: Entry[] = [];
  const seen = new Set<string>();
  let total = 0;
  let cursor = start;
  for (let index = 0; index < 3; index += 1) {
    if (cursor + 46 > end || !sig(bytes, cursor, "PK\x01\x02")) return null;
    const flags = u16(bytes, cursor + 8);
    if (u16(bytes, cursor + 10) !== 0 || (flags & ~0x0800) !== 0 || u16(bytes, cursor + 34) !== 0) return null;
    const crc = u32(bytes, cursor + 16);
    const compressed = u32(bytes, cursor + 20);
    const declared = u32(bytes, cursor + 24);
    const nameLength = u16(bytes, cursor + 28);
    if (u16(bytes, cursor + 30) !== 0 || u16(bytes, cursor + 32) !== 0) return null;
    const mode = (u32(bytes, cursor + 38) >>> 16) & 0o170000;
    if (mode !== 0 && mode !== 0o100000) return null;
    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > end) return null;
    let name: string;
    try { name = decoder.decode(bytes.subarray(nameStart, nameEnd)); } catch { return null; }
    const cap = FILES.find(([file]) => file === name)?.[1];
    if (cap === undefined || seen.has(name) || compressed !== declared || declared > cap) return null;
    total += declared;
    if (total > MAX_STYLE_ARCHIVE_BYTES) return null;
    seen.add(name);
    entries.push({ name, flags, crc, size: declared, offset: u32(bytes, cursor + 42) });
    cursor = nameEnd;
  }
  if (cursor !== end || seen.size !== FILES.length) return null;

  // Local headers must agree with the central directory and tile the whole region with no gaps,
  // so no hidden header, overlap, trailing data or metadata cloaking can slip past the library.
  const ordered = [...entries].sort((a, b) => a.offset - b.offset);
  let expected = 0;
  for (const entry of ordered) {
    const header = entry.offset;
    if (header !== expected || !sig(bytes, header, "PK\x03\x04")) return null;
    const nameLength = u16(bytes, header + 26);
    if (u16(bytes, header + 6) !== entry.flags || u16(bytes, header + 8) !== 0
      || u32(bytes, header + 14) !== entry.crc || u32(bytes, header + 18) !== entry.size
      || u32(bytes, header + 22) !== entry.size || u16(bytes, header + 28) !== 0
      || nameLength !== encoder.encode(entry.name).length) return null;
    const nameStart = header + 30;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > start || decoder.decode(bytes.subarray(nameStart, nameEnd)) !== entry.name) return null;
    expected = nameEnd + entry.size;
    if (expected > start) return null;
  }
  return expected === start ? ordered : null;
}

function readArchive(bytes: Uint8Array): Omit<StyleThemeSource, "bytes" | "source"> | null {
  const entries = preflight(bytes);
  if (!entries) return null;
  let files: Record<string, Uint8Array>;
  try { files = unzipSync(bytes); } catch { return null; }
  if (Object.keys(files).length !== entries.length) return null;
  const texts = new Map<string, string>();
  for (const entry of entries) {
    const data = files[entry.name];
    if (!(data instanceof Uint8Array) || data.byteLength !== entry.size) return null;
    // CRC-32 from the library writer's local header instead of a hand-rolled checksum.
    if (u32(zipSync({ [entry.name]: data }, { level: 0 }), 14) !== entry.crc) return null;
    const text = readText(data);
    if (text === null) return null;
    texts.set(entry.name, text);
  }
  const manifestText = texts.get("manifest.json");
  const css = texts.get("surface.css");
  const license = texts.get("LICENSE.txt");
  if (manifestText === undefined || css === undefined || license === undefined || !css.trim() || !license.trim()) return null;
  let value: unknown;
  try {
    value = JSON.parse(manifestText);
    if (hasDuplicateKeys(manifestText)) return null;
  } catch { return null; }
  if (!record(value) || !exact(value, MANIFEST_KEYS)
    || value.schema !== 2 || value.kind !== "zdeck-theme"
    || value.stylesheet !== "surface.css" || value.license !== "LICENSE.txt"
    || !Array.isArray(value.assets) || value.assets.length !== 0) return null;
  const packageValue = validateThemePackage(value.fallback);
  const presentation = validateThemePresentation(value.presentation);
  if (!packageValue || !presentation || packageValue.appearance.base !== "dark") return null;
  return { package: packageValue, css, presentation };
}

export function parseStyleThemeSource(source: unknown): StyleThemeSource | null {
  const bytes = decodeThemeSourceBytes(source);
  if (!bytes || typeof source !== "string") return null;
  if (source.startsWith(PREFIX)) {
    const archive = readArchive(bytes);
    return archive ? { ...archive, bytes, source } : null;
  }
  const packageValue = parseThemePackageBytes(bytes);
  if (!packageValue) return null;
  return {
    package: packageValue,
    css: "",
    presentation: presentationProfiles[packageValue.appearance.base],
    bytes,
    source,
  };
}
