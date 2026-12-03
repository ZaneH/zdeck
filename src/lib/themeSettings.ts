import { hasDuplicateKeys } from "./themePackage";
import type { ThemePackage } from "./themePackage";
import type { StorageLike } from "./types";

export const THEME_SETTINGS_KEY = "app.themeSettings.v1";
export const MAX_THEME_SETTINGS_BYTES = 80 * 1024;
export interface ThemePreferences {
  values: Record<string, Record<string, string>>;
  appAppearance: "light" | "dark";
}
export const DEFAULT_THEME_PREFERENCES: ThemePreferences = { values: {}, appAppearance: "dark" };
const identifier = /^[a-z][a-z0-9-]{0,63}$/;
const identity = /^(?:builtin:[a-z][a-z0-9-]{0,63}|[a-z][a-z0-9-]{0,63}@\d{1,4}\.\d{1,4}\.\d{1,4}#[a-f0-9]{64})$/;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** Same limits at storage, IPC and remote boundaries. Unknown declarations are retained, not executed. */
export function validateThemePreferences(value: unknown): ThemePreferences | null {
  if (!record(value) || Object.keys(value).length !== 2 || !record(value.values)
    || (value.appAppearance !== "light" && value.appAppearance !== "dark") || Object.keys(value.values).length > 64) return null;
  const values: ThemePreferences["values"] = {};
  for (const [key, settings] of Object.entries(value.values)) {
    if (!identity.test(key) || !record(settings) || Object.keys(settings).length > 8) return null;
    const choices: Record<string, string> = {};
    for (const [id, option] of Object.entries(settings)) {
      if (!identifier.test(id) || typeof option !== "string" || !identifier.test(option)) return null;
      Object.defineProperty(choices, id, { value: option, enumerable: true, writable: true, configurable: true });
    }
    values[key] = choices;
  }
  const result = { values, appAppearance: value.appAppearance };
  return new TextEncoder().encode(JSON.stringify(result)).length <= MAX_THEME_SETTINGS_BYTES ? result as ThemePreferences : null;
}

export function saveThemePreferences(storage: StorageLike | null, value: ThemePreferences): boolean {
  try {
    if (!storage || !validateThemePreferences(value)) return false;
    storage.setItem(THEME_SETTINGS_KEY, JSON.stringify(value));
    return true;
  } catch { return false; }
}

export function loadThemePreferences(storage: StorageLike | null): { value: ThemePreferences; error: string | null; loadFailed?: boolean } {
  try {
    if (!storage) throw new Error();
    const raw = storage.getItem(THEME_SETTINGS_KEY);
    if (raw !== null) {
      if (new TextEncoder().encode(raw).length > MAX_THEME_SETTINGS_BYTES || hasDuplicateKeys(raw)) throw new Error();
      const value = validateThemePreferences(JSON.parse(raw));
      if (!value) throw new Error();
      return { value, error: null };
    }
    const legacy = storage.getItem("app.subwayAppearance.v1");
    if (legacy === null) return { value: DEFAULT_THEME_PREFERENCES, error: null };
    if (new TextEncoder().encode(legacy).length > 32) throw new Error();
    const choice: unknown = JSON.parse(legacy);
    if (choice !== "light" && choice !== "dark" && choice !== "match") throw new Error();
    const value: ThemePreferences = { values: { "builtin:subway": { appearance: choice } }, appAppearance: "dark" };
    // Keep the old key intact, including when the new write fails.
    return { value, error: saveThemePreferences(storage, value) ? null : "Theme settings were not saved. This choice may not survive a restart." };
  } catch {
    return { value: DEFAULT_THEME_PREFERENCES, error: "Theme settings could not be loaded. Using declared defaults for this session.", loadFailed: true };
  }
}

export interface ThemeSettingsGroup { identity: string; package: ThemePackage }
