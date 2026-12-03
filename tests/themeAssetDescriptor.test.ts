import { describe, expect, it } from "vitest";
import fixture from "./fixtures/theme-packages/midnight-maze.json";
import settingsCases from "./fixtures/theme-packages/settings-cases.json";
import {
  MAX_DESCRIPTOR_CSS_BYTES,
  MAX_DESCRIPTOR_LICENSE_TEXT_BYTES,
  MAX_THEME_DESCRIPTOR_BYTES,
  VALIDATOR_VERSION,
  parseThemeAssetDescriptorBytes,
  verifyThemeAssetDescriptorBytes,
} from "../src/lib/themeAssetDescriptor";
import { validateThemePackage, type CustomThemeReference } from "../src/lib/themePackage";
import { presentationProfiles, validateThemePresentation } from "../src/lib/themePresentation";

const packageValue = validateThemePackage(fixture)!;
const EXPECTED: CustomThemeReference = {
  id: packageValue.id,
  version: packageValue.version,
  digest: "b".repeat(64),
};
const IMAGE_DIGEST = "c".repeat(64);
const FONT_DIGEST = "d".repeat(64);
// lightningcss prints url() dependencies as base64url hashes of "theme.css_<url>".
const PLACEHOLDER = "aBcD01";

function descriptor(): Record<string, any> {
  return {
    schema: 1,
    reference: { ...EXPECTED },
    validatorVersion: VALIDATOR_VERSION,
    package: structuredClone(packageValue),
    presentation: structuredClone(presentationProfiles.glass),
    css: `.deck{background:url("${PLACEHOLDER}")}`,
    urls: [{ placeholder: PLACEHOLDER, assetKey: "a0" }],
    assets: [
      { key: "a0", kind: "image", mime: "image/png", digest: IMAGE_DIGEST, bytes: 1024, width: 16, height: 16, license: "MIT" },
      { key: "a1", kind: "font", mime: "font/otf", digest: FONT_DIGEST, bytes: 2048, license: "OFL-1.1" },
    ],
    licenseText: "MIT\n",
  };
}

const encoder = new TextEncoder();
const encode = (value: unknown) => encoder.encode(JSON.stringify(value));
const parse = (
  bytes: Uint8Array,
  reference: CustomThemeReference = EXPECTED,
  expectedDescriptorDigest?: string,
) => parseThemeAssetDescriptorBytes(bytes, reference, expectedDescriptorDigest);

it.each(settingsCases)("prepared descriptor settings: $name", test => {
  const value = descriptor();
  value.package.settings = test.settings;
  expect(parse(encode(value)) !== null).toBe(test.valid);
  if (test.valid) expect(parse(encode(value))!.package.settings).toEqual(Array.isArray(test.settings) && test.settings.length ? test.settings : undefined);
});

function rejects(mutate: (value: any) => void) {
  const value = descriptor();
  mutate(value);
  expect(parse(encode(value))).toBeNull();
}

function rejectsText(text: string) {
  expect(parse(encoder.encode(text))).toBeNull();
}

function imageAssets(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    key: `a${index}`, kind: "image", mime: "image/png", digest: IMAGE_DIGEST,
    bytes: 1, width: 1, height: 1, license: "MIT",
  }));
}

async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

describe("theme asset descriptor parser", () => {
  it("verifies one owned snapshot even if the caller mutates its view", async () => {
    const input = encode(descriptor());
    const digest = await sha256(input);
    const pending = verifyThemeAssetDescriptorBytes(input, EXPECTED, digest);
    input.fill(0);
    expect(await pending).not.toBeNull();
  });

  it("accepts shared views by hashing a non-shared owned snapshot", async () => {
    const source = encode(descriptor());
    const shared = new Uint8Array(new SharedArrayBuffer(source.length));
    shared.set(source);
    expect(await verifyThemeAssetDescriptorBytes(shared, EXPECTED, await sha256(source))).not.toBeNull();
  });
  it("requires the neutral dark fallback emitted by native archive validation", () => {
    rejects(value => { value.package.appearance.base = "light"; });
  });

  it("accepts the native-shaped descriptor and preserves the branded presentation", () => {
    const parsed = parse(encode(descriptor()));
    expect(parsed).not.toBeNull();
    expect(parsed!.schema).toBe(1);
    expect(parsed!.validatorVersion).toBe(VALIDATOR_VERSION);
    expect(parsed!.reference).toEqual(EXPECTED);
    expect(parsed!.package.id).toBe(packageValue.id);
    // A branded profile survives: only validation can create it, never a cast.
    expect(parsed!.presentation).toEqual(validateThemePresentation(structuredClone(presentationProfiles.glass)));
    expect(parsed!.css).toContain(PLACEHOLDER);
    expect(parsed!.urls).toEqual([{ placeholder: PLACEHOLDER, assetKey: "a0" }]);
    expect(parsed!.assets.map((asset) => asset.kind)).toEqual(["image", "font"]);
    expect(parsed!.assets[0]).toMatchObject({ width: 16, height: 16, bytes: 1024 });
    expect("width" in parsed!.assets[1]).toBe(false);
    expect(parsed!.licenseText).toBe("MIT\n");
  });

  it("rejects bytes above the descriptor cap before decoding", () => {
    const body = encode(descriptor());
    const atCap = new Uint8Array(MAX_THEME_DESCRIPTOR_BYTES).fill(0x20);
    atCap.set(body);
    expect(parse(atCap)).not.toBeNull();
    const overCap = new Uint8Array(MAX_THEME_DESCRIPTOR_BYTES + 1).fill(0x20);
    overCap.set(body);
    expect(parse(overCap)).toBeNull();
  });

  it("rejects invalid UTF-8, a BOM and raw NUL bytes", () => {
    const invalid = encode(descriptor());
    invalid[3] = 0xff;
    expect(parse(invalid)).toBeNull();
    const body = encode(descriptor());
    expect(parse(new Uint8Array([0xef, 0xbb, 0xbf, ...body]))).toBeNull();
    expect(parse(new Uint8Array([...body, 0x00]))).toBeNull();
  });

  it("rejects duplicate JSON keys at the top level and at every nested level", () => {
    const text = JSON.stringify(descriptor());
    rejectsText(text.replace('"schema":1', '"schema":1,"schema":1'));
    rejectsText(text.replace('"license":"MIT"', '"license":"MIT","license":"MIT"'));
    rejectsText(text.replace('"mime":"image/png"', '"mime":"image/png","mime":"image/png"'));
    rejectsText(text.replace(`"placeholder":"${PLACEHOLDER}"`, `"placeholder":"${PLACEHOLDER}","placeholder":"x"`));
  });

  it("rejects unknown, null and extra fields instead of stripping them", () => {
    rejects((value) => { value.extra = 1; });
    rejects((value) => { value.assets = null; });
    rejects((value) => { value.presentation.extra = true; });
    rejects((value) => { value.package.appearance.colors.extra = "#000000"; });
    rejects((value) => { value.assets[0].path = "assets/paper.png"; });
    rejects((value) => { value.assets[0].url = "https://example.test/a.png"; });
    rejects((value) => { value.urls[0].path = "assets/paper.png"; });
    // A JSON key named __proto__ becomes an own key and is rejected by the exact key set.
    rejectsText(JSON.stringify(descriptor())
      .replace(',"licenseText"', ',"__proto__":{"polluted":true},"licenseText"'));
  });

  it("rejects a wrong validator version or schema", () => {
    rejects((value) => { value.validatorVersion = "theme-assets-0"; });
    rejects((value) => { value.schema = 2; });
    rejects((value) => { value.schema = "1"; });
  });

  it("rejects a reference or package identity that disagrees with the expected reference", () => {
    rejects((value) => { value.reference.digest = "e".repeat(64); });
    rejects((value) => { value.reference.id = "other-theme"; });
    rejects((value) => { value.reference.version = "9.9.9"; });
    rejects((value) => { value.package.id = "other-theme"; });
    rejects((value) => { value.package.version = "9.9.9"; });
    // A different expected reference never matches a well-formed descriptor.
    expect(parse(encode(descriptor()), { ...EXPECTED, digest: "f".repeat(64) })).toBeNull();
    expect(parse(encode(descriptor()), { ...EXPECTED, id: "other-theme" })).toBeNull();
  });

  it("checks the exact descriptor digest asynchronously and never trusts the wire hint", async () => {
    const bytes = encode(descriptor());
    const digest = await sha256(bytes);
    expect(await verifyThemeAssetDescriptorBytes(bytes, EXPECTED, digest)).not.toBeNull();
    expect(await verifyThemeAssetDescriptorBytes(bytes, EXPECTED, "a".repeat(64))).toBeNull();
    // Whitespace changes the bytes but not the parsed descriptor: the digest follows the bytes.
    const padded = encoder.encode(`${JSON.stringify(descriptor())}\n`);
    const paddedDigest = await sha256(padded);
    expect(paddedDigest).not.toBe(digest);
    expect(await verifyThemeAssetDescriptorBytes(padded, EXPECTED, digest)).toBeNull();
    expect(await verifyThemeAssetDescriptorBytes(padded, EXPECTED, paddedDigest)).not.toBeNull();
    expect(parse(bytes, EXPECTED, "not-a-digest")).toBeNull();
    expect(parse(bytes, EXPECTED, digest.toUpperCase())).toBeNull();
  });

  it("rejects MIME/kind mismatches and dimension fields on fonts", () => {
    rejects((value) => { value.assets[0].mime = "font/otf"; });
    rejects((value) => { value.assets[0].mime = "image/jpeg"; });
    rejects((value) => { value.assets[1].mime = "image/png"; });
    rejects((value) => { value.assets[1].mime = "font/woff2"; });
    rejects((value) => { value.assets[0].kind = "font"; });
    rejects((value) => { value.assets[0].width = 0; });
    rejects((value) => { delete value.assets[0].height; });
    rejects((value) => { value.assets[1].width = 16; });
    rejects((value) => { value.assets[1].height = 16; });
  });

  it("rejects dimensions outside the native image budgets", () => {
    rejects((value) => { value.assets[0].width = 4096; value.assets[0].height = 4096; });
    rejects((value) => { value.assets[0].width = 4097; });
    rejects((value) => { value.assets[0].height = 4097; });
    rejects((value) => { value.assets[0].width = -1; });
    rejects((value) => { value.assets[0].width = 1.5; });
    // Two 4096x1024 images hit the aggregate pixel cap exactly; a third exceeds it.
    const value = descriptor();
    value.assets = imageAssets(2);
    value.assets.forEach((asset: any) => { asset.width = 4096; asset.height = 1024; });
    value.urls = [];
    expect(parse(encode(value))).not.toBeNull();
    rejects((v) => {
      v.assets = imageAssets(3);
      v.assets.forEach((asset: any) => { asset.width = 4096; asset.height = 1024; });
      v.urls = [];
    });
  });

  it("rejects asset, font and byte totals outside the native budgets", () => {
    rejects((value) => { value.assets = imageAssets(17); value.urls = []; });
    rejects((value) => {
      value.assets = Array.from({ length: 5 }, (_, index) => ({
        key: `a${index}`, kind: "font", mime: "font/ttf", digest: FONT_DIGEST, bytes: 1, license: "MIT",
      }));
      value.urls = [];
    });
    rejects((value) => { value.assets[0].bytes = 32 * 1024 * 1024 + 1; });
    rejects((value) => { value.assets[1].bytes = 4 * 1024 * 1024 + 1; });
    rejects((value) => { value.assets[1].bytes = 0; });
    rejects((value) => { value.assets[0].digest = "C".repeat(64); });
    rejects((value) => { value.assets[0].digest = "c".repeat(63); });
    rejects((value) => {
      value.assets = imageAssets(2);
      value.assets.forEach((asset: any) => { asset.bytes = 17 * 1024 * 1024; });
      value.urls = [];
    });
  });

  it("requires keys a0..a15 in manifest order", () => {
    rejects((value) => { value.assets[1].key = "a2"; });
    rejects((value) => { value.assets[1].key = "b1"; });
    rejects((value) => { value.assets[0].key = "a1"; });
  });

  it("rejects unknown, duplicate or malformed url bindings", () => {
    rejects((value) => { value.urls[0].assetKey = "a2"; });
    rejects((value) => { value.urls[0].assetKey = "paper.png"; });
    rejects((value) => { value.urls[0].placeholder = ""; });
    rejects((value) => { value.urls[0].placeholder = "a b"; });
    rejects((value) => { value.urls[0].placeholder = "assets/paper.png"; });
    rejects((value) => { value.urls[0].placeholder = "p".repeat(65); });
    rejects((value) => { value.urls.push({ placeholder: PLACEHOLDER, assetKey: "a1" }); });
    rejects((value) => {
      value.urls = Array.from({ length: 257 }, (_, index) => ({ placeholder: `p${index}`, assetKey: "a0" }));
    });
    // Repeated bindings of one placeholder to the same asset are the native dedupe result.
    const repeated = descriptor();
    repeated.urls.push({ placeholder: PLACEHOLDER, assetKey: "a0" });
    expect(parse(encode(repeated))).toBeNull();
  });

  it("bounds the prepared CSS without re-parsing or re-sanitizing it", () => {
    rejects((value) => { value.css = "x".repeat(MAX_DESCRIPTOR_CSS_BYTES + 1); });
    rejects((value) => { value.css = `\uFEFF${value.css}`; });
    rejects((value) => { value.css = `${value.css}\0`; });
    const value = descriptor();
    value.css = "x".repeat(MAX_DESCRIPTOR_CSS_BYTES);
    expect(parse(encode(value))).not.toBeNull();
    // A native-prepared stylesheet is not reparsed: opaque-looking content stays as bytes.
    const opaque = descriptor();
    opaque.css = ".deck{background:var(--unresolved)}";
    expect(parse(encode(opaque))).not.toBeNull();
  });

  it("bounds the license text and each declared asset license", () => {
    rejects((value) => { value.licenseText = ""; });
    rejects((value) => { value.licenseText = "M".repeat(MAX_DESCRIPTOR_LICENSE_TEXT_BYTES + 1); });
    rejects((value) => { value.licenseText = `\uFEFFMIT`; });
    rejects((value) => { value.licenseText = "MIT\0"; });
    rejects((value) => { value.assets[0].license = ""; });
    rejects((value) => { value.assets[0].license = "MIT "; });
    rejects((value) => { value.assets[0].license = "M".repeat(81); });
    rejects((value) => { value.assets[0].license = "MIT\n"; });
    rejects((value) => { value.assets[0].license = "MI\u0000T"; });
    rejects((value) => { delete value.assets[0].license; });
    const value = descriptor();
    value.licenseText = "M".repeat(MAX_DESCRIPTOR_LICENSE_TEXT_BYTES);
    expect(parse(encode(value))).not.toBeNull();
    const long = descriptor();
    long.assets[0].license = "é".repeat(40);
    expect(parse(encode(long))).not.toBeNull();
  });
});
