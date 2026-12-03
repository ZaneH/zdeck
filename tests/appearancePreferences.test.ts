import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { loadAppearance, saveAppearance } from "../src/lib/appearancePreferences";
import { publishThemePreferences } from "../src/lib/useThemePreferences";
import { DEFAULT_THEME_PREFERENCES, THEME_SETTINGS_KEY, MAX_THEME_SETTINGS_BYTES, loadThemePreferences, saveThemePreferences, validateThemePreferences } from "../src/lib/themeSettings";
import type { ThemePreferences } from "../src/lib/themeSettings";

const memory = () => {
  const data = new Map<string, string>();
  return { data, storage: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } } };
};
const preferences = (option: string): ThemePreferences => ({ values: { "builtin:subway": { appearance: option } }, appAppearance: "dark" });

describe("generic theme preferences", () => {
  it("serializes native publication and exposes failures without blocking the next change", async () => {
    const native = vi.mocked(invoke);
    native.mockReset();
    let rejectFirst!: (reason: Error) => void;
    native.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
    native.mockResolvedValueOnce(null);
    const first = publishThemePreferences(preferences("dark"));
    const rejected = expect(first).rejects.toThrow("storage full");
    const second = publishThemePreferences(preferences("light"));
    await Promise.resolve();
    expect(native).toHaveBeenCalledTimes(1);
    rejectFirst(Error("storage full"));
    await rejected;
    await expect(second).resolves.toBeNull();
    expect(native.mock.calls).toEqual([
      ["theme_set_settings", { value: preferences("dark") }],
      ["theme_set_settings", { value: preferences("light") }],
    ]);
  });
  it.each(["light", "dark", "match"])("migrates %s once without deleting old choices", option => {
    const { data, storage } = memory();
    storage.setItem("app.subwayAppearance.v1", JSON.stringify(option));
    expect(loadThemePreferences(storage)).toEqual({ value: preferences(option), error: null });
    expect(loadThemePreferences(storage).value).toEqual(preferences(option));
    expect(data.get("app.subwayAppearance.v1")).toBe(JSON.stringify(option));
    const changed = preferences("other");
    expect(saveThemePreferences(storage, changed)).toBe(true);
    expect(loadThemePreferences(storage).value).toEqual(changed);
    const blocked = { getItem: storage.getItem, setItem() { throw Error("full"); } };
    data.delete(THEME_SETTINGS_KEY);
    expect(loadThemePreferences(blocked)).toEqual({ value: preferences(option), error: expect.any(String) });
    expect(data.has(THEME_SETTINGS_KEY)).toBe(false);
    expect(data.get("app.subwayAppearance.v1")).toBe(JSON.stringify(option));
  });
  it("distinguishes failed reads from failed migration writes and retries without overwriting", () => {
    const { data, storage } = memory();
    saveThemePreferences(storage, preferences("dark"));
    const blocked = { ...storage, getItem() { throw Error("temporarily unavailable"); } };
    expect(loadThemePreferences(blocked).loadFailed).toBe(true);
    expect(loadThemePreferences(storage)).toEqual({ value: preferences("dark"), error: null });
    expect(loadThemePreferences(storage).value).toEqual(preferences("dark"));
    storage.setItem(THEME_SETTINGS_KEY, "invalid");
    expect(loadThemePreferences(storage).loadFailed).toBe(true);
    expect(loadThemePreferences(storage).loadFailed).toBe(true);
    expect(data.get(THEME_SETTINGS_KEY)).toBe("invalid");
    data.delete(THEME_SETTINGS_KEY);
    storage.setItem("app.subwayAppearance.v1", '"dark"');
    const migration = loadThemePreferences({ ...storage, setItem() { throw Error("full"); } });
    expect(migration.error).toBeTruthy();
    expect(migration.loadFailed).not.toBe(true);
    expect(migration.value).toEqual(preferences("dark"));
  });
  it("round-trips third-party identity and values independently of decks and app appearance", () => {
    const { data, storage } = memory();
    const value: ThemePreferences = { values: { [`third-party@1.0.0#${"a".repeat(64)}`]: { contrast: "high", texture: "off" } }, appAppearance: "light" };
    expect(saveThemePreferences(storage, value)).toBe(true);
    expect(loadThemePreferences(storage)).toEqual({ value, error: null });
    saveAppearance(storage, "dark");
    expect([...data.keys()]).toEqual([THEME_SETTINGS_KEY, "app.appearance.v1"]);
  });
  it("rejects malformed, oversized and duplicate-key storage without overwriting it", () => {
    const { data, storage } = memory();
    for (const raw of ["invalid", "null", "{}", JSON.stringify({ ...preferences("dark"), extra: true }), " ".repeat(MAX_THEME_SETTINGS_BYTES + 1), '{"values":{},"values":{},"appAppearance":"dark"}']) {
      storage.setItem(THEME_SETTINGS_KEY, raw);
      expect(loadThemePreferences(storage).error).toEqual(expect.any(String));
      expect(data.get(THEME_SETTINGS_KEY)).toBe(raw);
    }
    for (const value of [ { values: {}, appAppearance: "match" }, { ...preferences("dark"), values: { "bad/url": {} } }, { ...preferences("dark"), values: Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`builtin:theme-${i}`, {}])) }, { ...preferences("dark"), values: { "builtin:theme": Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`setting-${i}`, "on"])) } } ]) {
      expect(validateThemePreferences(value)).toBeNull();
    }
    expect(loadThemePreferences(null)).toEqual({ value: DEFAULT_THEME_PREFERENCES, error: expect.any(String), loadFailed: true });
    expect(saveThemePreferences(null, preferences("dark"))).toBe(false);
  });
});

describe("app appearance preferences", () => {
  it.each(["light", "dark"] as const)("round-trips %s without touching deck theme storage", value => {
    const { data, storage } = memory();
    expect(loadAppearance(storage, "light")).toEqual({ value: "light", error: null });
    expect(saveAppearance(storage, value)).toBe(true);
    expect(loadAppearance(storage)).toEqual({ value, error: null });
    expect([...data.keys()]).toEqual(["app.appearance.v1"]);
  });
  it.each(["invalid", "null", "[]", '"system"', '"Light"', '{"version":1,"value":"light"}'])("surfaces invalid %s without overwriting", raw => {
    const { data, storage } = memory();
    storage.setItem("app.appearance.v1", raw);
    expect(loadAppearance(storage, "light")).toEqual({ value: "light", error: expect.any(String) });
    expect(data.get("app.appearance.v1")).toBe(raw);
  });
  it("surfaces unavailable storage without blocking launch", () => {
    const blocked = { getItem(): string { throw Error("blocked"); }, setItem() { throw Error("full"); } };
    expect(loadAppearance(blocked, "light")).toEqual({ value: "light", error: expect.any(String) });
    expect(saveAppearance(blocked, "dark")).toBe(false);
  });
});
