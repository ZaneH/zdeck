import { THEMES, type Theme } from "./types";

/** Exact UTF-8 byte budget for one theme package, including whitespace. */
export const MAX_THEME_PACKAGE_BYTES = 16 * 1024;
export const THEME_COLOR_KEYS = [
  "bg", "bgSoft", "surface", "surface2", "surface3", "border", "borderStrong",
  "text", "textMuted", "textFaint", "danger", "warning", "maze", "pellet", "tileSurface",
] as const;

export type ThemeColorKey = (typeof THEME_COLOR_KEYS)[number];
export type ThemeColors = Record<ThemeColorKey, string>;
export type ThemeMotif = "none" | "maze";

export interface ThemePackageAppearance {
  base: Theme;
  motif: ThemeMotif;
  colors: ThemeColors;
  tileRadius: number;
  sectionRadius: number;
}

export interface ThemeOverrides {
  colors?: Partial<ThemeColors>;
  tileRadius?: number;
  sectionRadius?: number;
  colorScheme?: "light" | "dark";
}

/** Two options also express on/off settings; options are always explicit, labeled values. */
export interface ThemeSetting {
  id: string;
  label: string;
  default: string;
  options: { id: string; label: string; appearance: ThemeOverrides | { light: ThemeOverrides; dark: ThemeOverrides } }[];
}

export interface ThemePackage {
  schema: 1;
  kind: "zdeck-theme";
  id: string;
  version: string;
  name: string;
  author: string;
  license: string;
  /** Plain metadata text. Never fetch, execute or render it as a link. */
  source: string;
  appearance: ThemePackageAppearance;
  settings?: ThemeSetting[];
}

export interface CustomThemeReference {
  id: string;
  version: string;
  digest: string;
}

const encoder = new TextEncoder();
const record = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);
const exact = (x: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(x).length === keys.length && keys.every((key) => Object.hasOwn(x, key));
const bytes = (x: string) => encoder.encode(x).length;
const metadata = (x: unknown, max: number): x is string =>
  typeof x === "string" && x.length > 0 && x.trim() === x && bytes(x) <= max && !/\p{Cc}/u.test(x)
  && !Array.from(x).some(char => { const point = char.codePointAt(0)!; return point >= 0xd800 && point <= 0xdfff; });
const themeId = (x: unknown): x is string => typeof x === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(x);
const versionString = (x: unknown): x is string => typeof x === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(x);
const digest = (x: unknown): x is string => typeof x === "string" && /^[a-f0-9]{64}$/.test(x);
const hexColor = (x: unknown): x is string => typeof x === "string" && /^#[0-9a-f]{6}$/.test(x);
const radius = (x: unknown): x is number => typeof x === "number" && Number.isSafeInteger(x) && x >= 0 && x <= 32;

const PACKAGE_KEYS = ["schema", "kind", "id", "version", "name", "author", "license", "source", "appearance"] as const;
const APPEARANCE_KEYS = ["base", "motif", "colors", "tileRadius", "sectionRadius"] as const;

/** Strict parsed-value validation, matching the Rust serde model. */
export function validateThemePackage(value: unknown): ThemePackage | null {
  if (!record(value) || !exact(value, Object.hasOwn(value, "settings") ? [...PACKAGE_KEYS, "settings"] : PACKAGE_KEYS) || value.schema !== 1 || value.kind !== "zdeck-theme"
    || !themeId(value.id) || !versionString(value.version)
    || !metadata(value.name, 80) || !metadata(value.author, 160)
    || !metadata(value.license, 80) || !metadata(value.source, 512)) return null;
  const appearance = value.appearance;
  if (!record(appearance) || !exact(appearance, APPEARANCE_KEYS)
    || !(THEMES as readonly string[]).includes(appearance.base as string)
    || (appearance.motif !== "none" && appearance.motif !== "maze")
    || !radius(appearance.tileRadius) || !radius(appearance.sectionRadius)
    || !record(appearance.colors) || !exact(appearance.colors, THEME_COLOR_KEYS)) return null;
  const colors = {} as ThemeColors;
  for (const key of THEME_COLOR_KEYS) {
    if (!hexColor(appearance.colors[key])) return null;
    colors[key] = appearance.colors[key];
  }
  const settings = Object.hasOwn(value, "settings") ? validateThemeSettings(value.settings) : undefined;
  if (settings === null) return null;
  return {
    ...(settings?.length ? { settings } : {}),
    schema: 1, kind: "zdeck-theme", id: value.id, version: value.version,
    name: value.name, author: value.author, license: value.license, source: value.source,
    appearance: {
      base: appearance.base as Theme, motif: appearance.motif,
      colors, tileRadius: appearance.tileRadius, sectionRadius: appearance.sectionRadius,
    },
  };
}

function validateOverrides(value: unknown): ThemeOverrides | null {
  if (!record(value) || !Object.keys(value).every(key => ["colors", "tileRadius", "sectionRadius", "colorScheme"].includes(key))) return null;
  if (Object.hasOwn(value, "tileRadius") && !radius(value.tileRadius)) return null;
  if (Object.hasOwn(value, "sectionRadius") && !radius(value.sectionRadius)) return null;
  if (Object.hasOwn(value, "colorScheme") && value.colorScheme !== "light" && value.colorScheme !== "dark") return null;
  if (Object.hasOwn(value, "colors") && (!record(value.colors) || !Object.entries(value.colors).every(([key, color]) =>
    (THEME_COLOR_KEYS as readonly string[]).includes(key) && hexColor(color)))) return null;
  const colors: Partial<ThemeColors> = {};
  if (record(value.colors)) for (const key of THEME_COLOR_KEYS) {
    if (Object.hasOwn(value.colors, key)) colors[key] = value.colors[key] as string;
  }
  // Canonical order and absent empty maps match native summaries and raw-source hydration.
  return {
    ...(Object.keys(colors).length ? { colors } : {}),
    ...(value.tileRadius !== undefined ? { tileRadius: value.tileRadius as number } : {}),
    ...(value.sectionRadius !== undefined ? { sectionRadius: value.sectionRadius as number } : {}),
    ...(value.colorScheme !== undefined ? { colorScheme: value.colorScheme as "light" | "dark" } : {}),
  };
}

export function validateThemeSettings(value: unknown): ThemeSetting[] | null {
  if (!Array.isArray(value) || value.length > 8) return null;
  const ids = new Set<string>();
  const settings: ThemeSetting[] = [];
  for (const setting of value) {
    if (!record(setting) || !exact(setting, ["id", "label", "default", "options"])
      || !themeId(setting.id) || ids.has(setting.id) || !metadata(setting.label, 80)
      || !themeId(setting.default) || !Array.isArray(setting.options) || setting.options.length < 2 || setting.options.length > 8) return null;
    ids.add(setting.id);
    const optionIds = new Set<string>();
    const options: ThemeSetting["options"] = [];
    for (const option of setting.options) {
      if (!record(option) || !exact(option, ["id", "label", "appearance"]) || !themeId(option.id)
        || optionIds.has(option.id) || !metadata(option.label, 80)) return null;
      optionIds.add(option.id);
      let appearance: ThemeSetting["options"][number]["appearance"] | null;
      if (record(option.appearance) && exact(option.appearance, ["light", "dark"])) {
        const light = validateOverrides(option.appearance.light);
        const dark = validateOverrides(option.appearance.dark);
        appearance = light && dark ? { light, dark } : null;
      } else appearance = validateOverrides(option.appearance);
      if (!appearance) return null;
      options.push({ id: option.id, label: option.label, appearance });
    }
    if (!optionIds.has(setting.default)) return null;
    settings.push({ id: setting.id, label: setting.label, default: setting.default, options });
  }
  return settings;
}

/** Declaration order wins for overlapping tokens; unknown stored values use declared defaults. */
export function resolveThemeSettings(pkg: ThemePackage, values: Readonly<Record<string, string>> = {}, app: "light" | "dark" = "dark"):
  { appearance: ThemePackageAppearance; colorScheme?: "light" | "dark" } {
  let appearance = { ...pkg.appearance, colors: { ...pkg.appearance.colors } };
  let colorScheme: "light" | "dark" | undefined;
  for (const setting of pkg.settings ?? []) {
    const option = setting.options.find(option => option.id === values[setting.id])
      ?? setting.options.find(option => option.id === setting.default)!;
    const override = "light" in option.appearance ? option.appearance[app] : option.appearance;
    appearance = { ...appearance,
      ...(override.tileRadius !== undefined ? { tileRadius: override.tileRadius } : {}),
      ...(override.sectionRadius !== undefined ? { sectionRadius: override.sectionRadius } : {}),
      colors: { ...appearance.colors, ...override.colors } };
    colorScheme = override.colorScheme ?? colorScheme;
  }
  return { appearance, ...(colorScheme ? { colorScheme } : {}) };
}

// JSON.parse drops duplicate keys; serde rejects them. Scan only keys after JSON syntax validation.
export function hasDuplicateKeys(text: string): boolean {
  const stack: ({ keys: Set<string>; expectingKey: boolean } | null)[] = [];
  for (const token of text.matchAll(/"(?:\\.|[^"\\])*"|[{}\[\],:]/g)) {
    const value = token[0];
    const current = stack.at(-1);
    if (value === "{") stack.push({ keys: new Set(), expectingKey: true });
    else if (value === "[") stack.push(null);
    else if (value === "}" || value === "]") stack.pop();
    else if (current && value === ",") current.expectingKey = true;
    else if (current && value === ":") current.expectingKey = false;
    else if (current?.expectingKey && value.startsWith('"')) {
      const key: string = JSON.parse(value);
      if (current.keys.has(key)) return true;
      current.keys.add(key);
      current.expectingKey = false;
    }
  }
  return false;
}

/** Parses bounded raw package bytes. Rejects BOM, invalid UTF-8 and malformed/duplicate-key JSON. */
export function parseThemePackageBytes(input: Uint8Array): ThemePackage | null {
  if (!(input instanceof Uint8Array) || input.byteLength > MAX_THEME_PACKAGE_BYTES) return null;
  if (input.byteLength >= 3 && input[0] === 0xef && input[1] === 0xbb && input[2] === 0xbf) return null;
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(input); } catch { return null; }
  try {
    const value: unknown = JSON.parse(text);
    return hasDuplicateKeys(text) ? null : validateThemePackage(value);
  } catch { return null; }
}

export function validateCustomThemeReference(value: unknown): CustomThemeReference | null {
  if (!record(value) || !exact(value, ["id", "version", "digest"])
    || !themeId(value.id) || !versionString(value.version) || !digest(value.digest)) return null;
  return { id: value.id, version: value.version, digest: value.digest };
}
