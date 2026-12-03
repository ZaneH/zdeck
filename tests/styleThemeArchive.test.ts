import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { presentationProfiles } from "../src/lib/themePresentation";
import {
  MAX_STYLE_ARCHIVE_BYTES, MAX_STYLE_SOURCE_BYTES, PREFIX,
  decodeThemeSourceBytes, parseStyleThemeSource,
} from "../src/lib/styleThemeArchive";
import { TERMINAL_THEME_DIGEST, TERMINAL_THEME_SOURCE } from "../src/generated/terminalTheme";

const read = (path: string) => readFileSync(new URL(path, import.meta.url));
const archive = new Uint8Array(read("../packages/themes/terminal.zdeck-theme.zip"));
const files = {
  "manifest.json": new Uint8Array(read("../packages/themes/terminal/manifest.json")),
  "surface.css": new Uint8Array(read("../packages/themes/terminal/surface.css")),
  "LICENSE.txt": new Uint8Array(read("../packages/themes/terminal/LICENSE.txt")),
};
const legacy = read("../tests/fixtures/theme-packages/midnight-maze.json").toString("utf8");
const sourceOf = (bytes: Uint8Array) => PREFIX + Buffer.from(bytes).toString("base64");
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const clone = () => ({ ...files });
const build = (entries: Record<string, Uint8Array> = clone(), options: { level?: 0 | 6; mtime?: Date } = {}) =>
  zipSync(entries, { level: options.level ?? 0, mtime: options.mtime ?? new Date("2020-01-01T00:00:00Z") });
const withManifest = (mutate: (value: any) => void) => {
  const value = JSON.parse(new TextDecoder().decode(files["manifest.json"]));
  mutate(value);
  return build({ ...clone(), "manifest.json": new TextEncoder().encode(JSON.stringify(value)) });
};
const centralStart = (bytes: Uint8Array) => u32(bytes, bytes.length - 22 + 16);

describe("style theme archive fixture", () => {
  const cases = JSON.parse(read("./fixtures/theme-packages/settings-cases.json").toString("utf8")) as { name: string; settings: unknown; valid: boolean }[];
  it.each(cases)("archive fallback settings: $name", test => {
    const source = sourceOf(withManifest(value => { value.fallback.settings = test.settings; }));
    expect(parseStyleThemeSource(source) !== null).toBe(test.valid);
    if (test.valid) expect(parseStyleThemeSource(source)!.package.settings).toEqual(Array.isArray(test.settings) && test.settings.length ? test.settings : undefined);
  });
  it("packages a reproducible archive whose generated source and digest match", () => {
    expect(archive.byteLength).toBeLessThanOrEqual(MAX_STYLE_ARCHIVE_BYTES);
    expect(TERMINAL_THEME_SOURCE.startsWith(PREFIX)).toBe(true);
    expect(new Uint8Array(decodeThemeSourceBytes(TERMINAL_THEME_SOURCE)!)).toEqual(archive);
    expect(createHash("sha256").update(archive).digest("hex")).toBe(TERMINAL_THEME_DIGEST);
    expect(TERMINAL_THEME_SOURCE.length).toBeLessThanOrEqual(MAX_STYLE_SOURCE_BYTES);
    expect(build().byteLength).toBe(archive.byteLength);
    expect(Buffer.from(build()).equals(Buffer.from(archive))).toBe(true);
  });

  it("parses the archive into a dark terminal fallback package and a scoped stylesheet", () => {
    const parsed = parseStyleThemeSource(TERMINAL_THEME_SOURCE);
    expect(parsed).not.toBeNull();
    expect(parsed!.bytes).toEqual(archive);
    expect(parsed!.source).toBe(TERMINAL_THEME_SOURCE);
    expect(parsed!.package).toMatchObject({
      schema: 1, kind: "zdeck-theme", id: "terminal", version: "0.1.0", name: "Wasteland Terminal",
      author: "Zane Helton", license: "MIT",
      appearance: { base: "dark", motif: "none", tileRadius: 2, sectionRadius: 10 },
    });
    expect(parsed!.package.appearance.colors).toMatchObject({
      bg: "#0b0f08", surface: "#141b10", borderStrong: "#5c7a4b", text: "#dcf3c8", tileSurface: "#131a0f",
    });
    expect(parsed!.css).toBe(new TextDecoder().decode(files["surface.css"]));
    expect(parsed!.presentation.sliderAxis).toBe("horizontal");
    expect(parsed!.presentation.rules).toHaveLength(2);
    expect(parsed!.presentation).toEqual(presentationProfiles.terminal);
    expect(parsed!.presentation.rules[0]).toMatchObject({ match: { presentation: "dial" }, minColumns: 1, minWidth: 130 });
    expect(parsed!.presentation.rules[1]).toMatchObject({ match: {}, shape: "tile" });
    expect(Object.keys(parsed!.presentation.rules[1]).sort()).toEqual([
      "defaultColumns", "defaultRows", "match", "maxColumns", "maxRows", "minColumns", "minRows", "shape",
    ]);
  });

  it("keeps the package surface free of trusted chrome and appearance-name selectors", () => {
    const css = parseStyleThemeSource(TERMINAL_THEME_SOURCE)!.css;
    for (const forbidden of [
      "terminal", "data-theme", "topbar", "inspector", "settings", "phone-shell", "remote-app",
      "url(", "@import", "expression(", "javascript:",
    ]) expect(css).not.toContain(forbidden);
    expect(css).toContain(":root {");
    expect(css).toContain(":is(.deck-section, .phone-section)");
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toContain("--mono: ui-monospace");
    expect(css).not.toContain("settings");
  });

  it("ships the root MIT license unchanged", () => {
    expect(Buffer.from(files["LICENSE.txt"]).equals(read("../LICENSE"))).toBe(true);
  });

  it("reads schema-1 JSON sources unchanged through the same entry point", () => {
    const parsed = parseStyleThemeSource(legacy);
    expect(parsed).not.toBeNull();
    expect(parsed!.package.id).toBe("midnight-maze");
    expect(parsed!.css).toBe("");
    expect(parsed!.presentation).toBe(presentationProfiles.dark);
    expect(parsed!.bytes).toEqual(new TextEncoder().encode(legacy));
    expect(parsed!.source).toBe(legacy);
    expect(parseStyleThemeSource("not a theme")).toBeNull();
    expect(parseStyleThemeSource(42)).toBeNull();
  });
});

describe("style theme source decoding", () => {
  it("decodes canonical base64 and legacy UTF-8 within the byte budgets", () => {
    expect(decodeThemeSourceBytes(sourceOf(build()))).toEqual(build());
    expect(decodeThemeSourceBytes(legacy)).toEqual(new TextEncoder().encode(legacy));
    expect(decodeThemeSourceBytes(42)).toBeNull();
    expect(decodeThemeSourceBytes("x".repeat(MAX_STYLE_ARCHIVE_BYTES + 1))).toBeNull();
  });

  it("rejects non-canonical or over-budget base64 before decoding", () => {
    const body = Buffer.from(build()).toString("base64");
    for (const text of [
      `${PREFIX}${body}\n`, `${PREFIX} ${body}`, `${PREFIX}${body.slice(0, 4)}-${body.slice(4)}`,
      `${PREFIX}${body}=`, `${PREFIX}AB==`, `${PREFIX}AAAA==`, `${PREFIX}`, PREFIX,
    ]) expect(decodeThemeSourceBytes(text)).toBeNull();
    expect(decodeThemeSourceBytes(`${PREFIX}${"A".repeat(MAX_STYLE_SOURCE_BYTES + 4)}`)).toBeNull();
    const payload = build();
    const over = new Uint8Array(MAX_STYLE_ARCHIVE_BYTES + 1);
    over.set(payload);
    expect(decodeThemeSourceBytes(sourceOf(over))).toBeNull();
  });
});

describe("style theme archive structural rejection", () => {
  it("rejects extra, missing, aliased and nested entries", () => {
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "extra.txt": new Uint8Array([65]) })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(build({ "manifest.json": files["manifest.json"], "surface.css": files["surface.css"] })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "Surface.css": files["surface.css"] })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "dir/manifest.json": files["manifest.json"] })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "dir/": new Uint8Array([]) })))).toBeNull();
  });

  it("rejects deflate and EOCD/central-directory tampering before decoding entries", () => {
    expect(parseStyleThemeSource(sourceOf(build(clone(), { level: 6 })))).toBeNull();
    const count = new Uint8Array(build());
    count[count.length - 22 + 10] = 4;
    expect(parseStyleThemeSource(sourceOf(count))).toBeNull();
    const start = new Uint8Array(build());
    start[start.length - 22 + 16] = 1;
    expect(parseStyleThemeSource(sourceOf(start))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(archive.subarray(0, archive.length - 1)))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(new Uint8Array([...build(), 0x41])))).toBeNull();
  });

  it("rejects encryption flags, link modes and extra-field metadata", () => {
    const encrypted = new Uint8Array(build());
    encrypted[6] |= 1;
    encrypted[centralStart(encrypted) + 8] |= 1;
    expect(parseStyleThemeSource(sourceOf(encrypted))).toBeNull();
    const link = new Uint8Array(build());
    link[centralStart(link) + 41] = 0xa0;
    expect(parseStyleThemeSource(sourceOf(link))).toBeNull();
    const extra = new Uint8Array(build());
    extra[centralStart(extra) + 30] = 1;
    expect(parseStyleThemeSource(sourceOf(extra))).toBeNull();
  });

  it("rejects CRC, header and local-offset disagreements", () => {
    const centralCrc = new Uint8Array(build());
    centralCrc[centralStart(centralCrc) + 16] ^= 0xff;
    expect(parseStyleThemeSource(sourceOf(centralCrc))).toBeNull();
    const bothCrc = new Uint8Array(build());
    bothCrc[centralStart(bothCrc) + 16] ^= 0xff;
    bothCrc[14] ^= 0xff;
    expect(parseStyleThemeSource(sourceOf(bothCrc))).toBeNull();
    const method = new Uint8Array(build());
    method[8] = 8;
    expect(parseStyleThemeSource(sourceOf(method))).toBeNull();
    const offset = new Uint8Array(build());
    offset[centralStart(offset) + 42] = 4;
    expect(parseStyleThemeSource(sourceOf(offset))).toBeNull();
  });

  it("rejects raw file encodings and empty license or stylesheet", () => {
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "surface.css": new Uint8Array([0xef, 0xbb, 0xbf, 65]) })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "manifest.json": new Uint8Array([0x7b, 0xff, 0x7d]) })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "manifest.json": new Uint8Array([...files["manifest.json"], 0]) })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "LICENSE.txt": new Uint8Array([]) })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "surface.css": new Uint8Array([]) })))).toBeNull();
  });

  it("rejects over-cap files by declared metadata", () => {
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "surface.css": new Uint8Array(32 * 1024 + 1).fill(65) })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "manifest.json": new Uint8Array(16 * 1024 + 1).fill(65) })))).toBeNull();
  });

  it("rejects unknown manifest keys, wrong schema, empty assets and unsafe fallback", () => {
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.digest = "x"; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.schema = 1; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.stylesheet = "other.css"; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.license = "LICENSE"; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.assets = ["a.css"]; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.fallback.appearance.base = "terminal"; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.fallback.appearance.colors.bg = "red"; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { delete v.fallback.appearance.motif; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.fallback.schema = 2; })))).toBeNull();
  });

  it("rejects duplicate manifest keys and invalid presentation profiles", () => {
    const text = new TextDecoder().decode(files["manifest.json"]);
    const duplicate = new TextEncoder().encode(text.replace('"schema": 2,', '"schema": 2, "schema": 2,'));
    expect(parseStyleThemeSource(sourceOf(build({ ...clone(), "manifest.json": duplicate })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.presentation.sliderAxis = "diagonal"; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.presentation.rules = []; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.presentation.rules[0].shape = "Terminal"; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { v.presentation.rules[0].minColumns = 9; })))).toBeNull();
    expect(parseStyleThemeSource(sourceOf(withManifest((v) => { delete v.presentation; })))).toBeNull();
  });
});
