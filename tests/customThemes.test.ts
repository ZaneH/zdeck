import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDefaultDeck, setCustomTheme, setTheme } from "../src/lib/deck";
import { builtinThemePackages, terminalStyleTheme } from "../src/lib/builtinStyleThemes";
import { setSectionCustomTheme, setSectionTheme } from "../src/lib/sections";
import { applyTheme } from "../src/lib/theme";
import { parseThemePackageBytes, validateThemePackage } from "../src/lib/themePackage";
import { VALIDATOR_VERSION } from "../src/lib/themeAssetDescriptor";
import { presentationProfiles, validateThemePresentation } from "../src/lib/themePresentation";
import type { PreparedRuntimeTheme } from "../src/lib/runtimeThemes";
import type { CustomThemeReference, ThemePackage } from "../src/lib/themePackage";
import {
  appearanceTokens,
  activeThemeSettings,
  customBackdropStyle,
  customThemeStyle,
  deckThemeReferences,
  findInstalledTheme,
  isThemeInUse,
  missingThemeWarning,
  referenceKey,
  resolveDeckTheme,
  resolveSectionTheme,
} from "../src/lib/customThemes";
import type { InstalledTheme } from "../src/lib/customThemes";

const source = readFileSync(new URL("./fixtures/theme-packages/midnight-maze.json", import.meta.url), "utf8");
const pkg = parseThemePackageBytes(new TextEncoder().encode(source)) as ThemePackage;
const reference: CustomThemeReference = { id: pkg.id, version: pkg.version, digest: "a".repeat(64) };
const installed: InstalledTheme = { package: pkg, reference, source };
const prepared: PreparedRuntimeTheme = {
  kind: "prepared",
  package: pkg,
  reference,
  descriptor: {
    schema: 1,
    reference,
    validatorVersion: VALIDATOR_VERSION,
    package: pkg,
    presentation: validateThemePresentation(structuredClone(presentationProfiles.glass))!,
    css: ".deck { color: #f1f4ff; }",
    urls: [],
    assets: [],
    licenseText: "MIT\n",
  },
  load: async () => new Uint8Array(),
};
const PAGE = "page_stream";
const FIRST = "page_stream_section";

describe("external theme resolution and safe host tokens", () => {
  it("uses identical declared settings for built-in, installed and prepared themes", () => {
    const deck = setTheme(createDefaultDeck(), "subway");
    const section = deck.pages[0].sections[0];
    const thirdParty = { ...installed, package: { ...builtinThemePackages.subway!, id: pkg.id, version: pkg.version, name: "Third party",
      appearance: { ...builtinThemePackages.subway!.appearance, base: "dark" as const } } };
    const customDeck = setCustomTheme(deck, reference, "subway");
    for (const option of ["light", "dark", "match"]) for (const appAppearance of ["light", "dark"] as const) {
      const preferences = { values: { "builtin:subway": { appearance: option }, [referenceKey(reference)]: { appearance: option } }, appAppearance };
      const builtin = resolveDeckTheme(deck, [], preferences);
      const expected = option === "match" ? appAppearance : option;
      expect(builtin.style.colorScheme).toBe(expected);
      expect(builtin.style).toEqual(resolveDeckTheme(customDeck, [thirdParty], preferences).style);
      expect(builtin.style).toEqual(resolveDeckTheme(customDeck, [{ ...prepared, package: thirdParty.package, descriptor: { ...prepared.descriptor, package: thirdParty.package } }], preferences).style);
      expect(resolveSectionTheme(deck, section, [], preferences).style).toEqual(builtin.style);
      expect(resolveSectionTheme(deck, { ...section, theme: "light" }, [], preferences).style).toEqual({});
    }
    expect(resolveDeckTheme(deck, []).style.colorScheme).toBe("light");
    expect(resolveSectionTheme(customDeck, section, [installed]).style).toEqual(customThemeStyle(pkg));
    const mixed = { ...deck, pages: [{ ...deck.pages[0], sections: [section, { ...section, id: "custom", theme: "subway" as const, customTheme: reference }] }] };
    expect(activeThemeSettings(mixed, [thirdParty]).map(group => group.identity)).toEqual(["builtin:subway", referenceKey(reference)]);
  });
  it("maps every package color and radius to a host token with no raw style field", () => {
    const tokens = appearanceTokens(pkg.appearance);
    expect(tokens["--bg"]).toBe("#05060c");
    expect(tokens["--surface-2"]).toBe("#111a3a");
    expect(tokens["--tile-surface"]).toBe("#101a38");
    expect(tokens["--section-bg"]).toBe("#05060c");
    expect(tokens["--tile-radius"]).toBe("8px");
    expect(tokens["--section-radius"]).toBe("12px");
    expect(Object.keys(tokens).every((key) => key.startsWith("--"))).toBe(true);
    const style = customThemeStyle(pkg) as Record<string, string>;
    expect(style["--custom-motif-image"]).toContain("data:image/svg+xml");
    expect(JSON.stringify(style)).not.toContain("url(\"https:");
  });

  it("rejects an invalid package instead of emitting arbitrary CSS", () => {
    expect(customThemeStyle({ ...pkg, css: "body{display:none}" } as never)).toBeNull();
    expect(customThemeStyle({ ...pkg, appearance: { ...pkg.appearance, colors: { ...pkg.appearance.colors, bg: "url(https://example.com)" } } } as never)).toBeNull();
  });

  it("matches only the exact id, version and digest and never substitutes another digest", () => {
    expect(findInstalledTheme([installed], reference)?.package).toEqual(pkg);
    const different = { ...reference, digest: "b".repeat(64) };
    expect(findInstalledTheme([installed], different)).toBeNull();
    const deck = setCustomTheme(createDefaultDeck(), different, "dark");
    const resolved = resolveDeckTheme(deck, [installed]);
    expect(resolved.appearance).toBe("dark");
    expect(resolved.missing).toBe(true);
    expect(resolved.custom).toBeNull();
    expect(resolved.style).toEqual({});
  });

  it("resolves deck and section custom appearances from their own references", () => {
    const deck = setSectionCustomTheme(
      setCustomTheme(createDefaultDeck(), reference, "glass"),
      FIRST,
      reference,
      "terminal",
    );
    expect(resolveDeckTheme(deck, [installed]).appearance).toBe("dark");
    const section = deck.pages[0].sections[0];
    expect(resolveSectionTheme(deck, section, [installed])).toMatchObject({
      appearance: "dark", missing: false, motif: "maze",
    });
  });

  it("resolves a prepared runtime theme through its verified descriptor and presentation", () => {
    const deck = setCustomTheme(createDefaultDeck(), reference, "glass");
    const resolved = resolveDeckTheme(deck, [prepared]);
    expect(resolved.custom).toMatchObject(prepared);
    expect(resolved.appearance).toBe(pkg.appearance.base);
    expect(resolved.missing).toBe(false);
    expect(resolved.surface).toEqual({
      descriptor: prepared.descriptor,
      load: prepared.load,
      presentation: prepared.descriptor.presentation,
    });
    expect(resolved.surface && "css" in resolved.surface).toBe(false);
    expect(findInstalledTheme([prepared], reference)).toMatchObject(prepared);
    const section = deck.pages[0].sections[0];
    expect(resolveSectionTheme(deck, section, [prepared]).surface).toEqual(resolved.surface);
  });

  it("keeps an explicit built-in section free of the deck's custom overlay", () => {
    const deck = setSectionTheme(setCustomTheme(createDefaultDeck(), reference, "dark"), PAGE, FIRST, "light");
    const section = deck.pages[0].sections[0];
    expect(section.customTheme).toBeUndefined();
    const resolved = resolveSectionTheme(deck, section, [installed]);
    expect(resolved.appearance).toBe("light");
    expect(resolved.custom).toBeNull();
    expect(resolved.missing).toBe(false);
    expect(resolved.style).toEqual({});
  });

  it("reports an unavailable section without falling back to the deck overlay", () => {
    const deck = setSectionCustomTheme(createDefaultDeck(), FIRST, reference, "terminal");
    expect(resolveSectionTheme(deck, deck.pages[0].sections[0], []).missing).toBe(true);
    expect(resolveSectionTheme(deck, deck.pages[0].sections[0], []).custom).toBeNull();
  });

  it("detects in-use references and produces concise recovery text", () => {
    const deck = setSectionCustomTheme(setCustomTheme(createDefaultDeck(), reference, "dark"), FIRST, reference, "glass");
    expect(isThemeInUse(deck, reference)).toBe(true);
    expect(isThemeInUse(deck, { ...reference, digest: "c".repeat(64) })).toBe(false);
    expect(deckThemeReferences(deck)).toEqual([reference, reference]);
    expect(missingThemeWarning(deck, [installed])).toBeNull();
    expect(missingThemeWarning(deck, [])).toContain("midnight-maze 0.1.0");
    expect(missingThemeWarning(createDefaultDeck(), [])).toBeNull();
    expect(referenceKey(reference)).toBe(`${reference.id}@${reference.version}#${reference.digest}`);
  });

  it("keeps package tokens off the document root and clears legacy root values", () => {
    const properties = new Map<string, string>([["--bg", "#05060c"], ["--custom-motif-image", "url(legacy)"]]);
    const root = {
      dataset: { customTheme: "true", customMotif: "maze" } as Record<string, string>,
      style: {
        setProperty: (key: string, value: string) => { properties.set(key, value); },
        removeProperty: (key: string) => { properties.delete(key); },
      },
    };
    vi.stubGlobal("document", { documentElement: root, querySelector: () => null });
    applyTheme("light", "#6ee7b7");
    expect(root.dataset).toEqual({ theme: "light" });
    expect(properties.has("--bg")).toBe(false);
    expect(properties.has("--tile-radius")).toBe(false);
    expect(properties.has("--custom-motif-image")).toBe(false);
    expect(properties.get("--accent")).toBe("#6ee7b7");
    vi.unstubAllGlobals();
  });

  it("resolves section palette tokens only for available packages", () => {
    const deck = setCustomTheme(createDefaultDeck(), reference, pkg.appearance.base);
    expect(resolveDeckTheme(deck, [installed]).style).toEqual(appearanceTokens(pkg.appearance));
    expect(resolveDeckTheme(createDefaultDeck(), [installed]).style).toEqual({});
    const missing = setCustomTheme(createDefaultDeck(), { ...reference, digest: "b".repeat(64) }, "dark");
    expect(resolveDeckTheme(missing, [installed]).style).toEqual({});
  });

  it("gives the built-in terminal and its imported archive the same section palette", () => {
    expect(terminalStyleTheme).not.toBeNull();
    const builtin = resolveDeckTheme(setTheme(createDefaultDeck(), "terminal"), []);
    const imported = resolveDeckTheme(
      setCustomTheme(createDefaultDeck(), terminalStyleTheme!.reference, terminalStyleTheme!.package.appearance.base),
      [terminalStyleTheme!],
    );
    expect(Object.keys(builtin.style).length).toBeGreaterThan(0);
    expect(imported.style).toEqual(builtin.style);
    expect(imported.surface && "css" in imported.surface ? imported.surface.presentation : null)
      .toBe(terminalStyleTheme!.style!.presentation);
  });

  it("exposes only package background and motif for the editor backdrop", () => {
    const backdrop = customBackdropStyle(installed) as Record<string, string>;
    expect(Object.keys(backdrop).sort()).toEqual(["--custom-motif-image", "backgroundColor"]);
    expect(backdrop.backgroundColor).toBe("#05060c");
    expect(backdrop["--custom-motif-image"]).toContain("data:image/svg+xml");
    expect(customBackdropStyle(null)).toBeNull();
    expect(appearanceTokens({ ...pkg.appearance, motif: "none" })["--custom-motif-image"]).toBe("none");
  });

  afterEach(() => vi.unstubAllGlobals());

  it("accepts only a validated package from an injected adapter", () => {
    expect(validateThemePackage(pkg)).not.toBeNull();
    const bad = { ...installed, package: { ...pkg, author: " padded" } } as InstalledTheme;
    expect(findInstalledTheme([bad], reference)).toBeNull();
  });
});
