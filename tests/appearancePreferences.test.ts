import { describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
import { loadAppearance, saveAppearance, loadSubwayAppearance, saveSubwayAppearance, resolveSubwayAppearance, publishSubwayAppearance } from "../src/lib/appearancePreferences";

const memory = () => {
  const data = new Map<string, string>();
  return { data, storage: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } } };
};

describe("Subway appearance preferences", () => {
  it("serializes native publication and exposes failures without blocking the next change", async () => {
    const native = vi.mocked(invoke);
    native.mockReset();
    let rejectFirst!: (reason: Error) => void;
    native.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }));
    native.mockResolvedValueOnce(null);
    const first = publishSubwayAppearance("dark");
    const rejected = expect(first).rejects.toThrow("storage full");
    const second = publishSubwayAppearance("light");
    await Promise.resolve();
    expect(native).toHaveBeenCalledTimes(1);
    rejectFirst(Error("storage full"));
    await rejected;
    await expect(second).resolves.toBeNull();
    expect(native.mock.calls).toEqual([
      ["theme_set_subway_tone", { tone: "dark" }],
      ["theme_set_subway_tone", { tone: "light" }],
    ]);
  });
  it.each(["light", "dark", "match"] as const)("round-trips %s independently of decks and app appearance", value => {
    const { data, storage } = memory();
    expect(loadSubwayAppearance(storage)).toEqual({ value: "light", error: null });
    saveAppearance(storage, "dark");
    expect(saveSubwayAppearance(storage, value)).toBe(true);
    const restarted = loadSubwayAppearance(storage);
    expect(restarted).toEqual({ value, error: null });
    expect(loadAppearance(storage).value).toBe("dark");
    expect([...data.keys()]).toEqual(["app.appearance.v1", "app.subwayAppearance.v1"]);
    for (const app of ["light", "dark"] as const) {
      expect(resolveSubwayAppearance(restarted.value, app)).toBe(value === "match" ? app : value);
    }
  });

  it("reports invalid and unavailable storage and leaves corrupt data untouched", () => {
    const { data, storage } = memory();
    for (const raw of ["invalid", "null", '"system"', "{}", '"Light"']) {
      storage.setItem("app.subwayAppearance.v1", raw);
      expect(loadSubwayAppearance(storage)).toEqual({ value: "light", error: expect.any(String) });
      expect(data.get("app.subwayAppearance.v1")).toBe(raw);
    }
    const blocked = { getItem(): string { throw Error("blocked"); }, setItem() { throw Error("full"); } };
    for (const storage of [null, blocked]) {
      expect(loadSubwayAppearance(storage)).toEqual({ value: "light", error: expect.any(String) });
      expect(saveSubwayAppearance(storage, "dark")).toBe(false);
    }
  });
});

describe("app appearance preferences", () => {
  it.each(["light", "dark"] as const)("round-trips %s without touching deck theme storage", value => {
    const { data, storage } = memory();
    expect(loadAppearance(storage, "light")).toEqual({ value: "light", error: null });
    expect(saveAppearance(storage, value)).toBe(true);
    expect(loadAppearance(storage, value === "light" ? "dark" : "light")).toEqual({ value, error: null });
    expect([...data.keys()]).toEqual(["app.appearance.v1"]);
    expect([...data.values()]).toEqual([JSON.stringify(value)]);
  });

  it.each(["invalid", "null", "[]", '"system"', '"Light"', '{"version":1,"value":"light"}', '{"appearance":"dark"}'])(
    "uses the fallback but surfaces an error for %s", raw => {
      const { data, storage } = memory();
      storage.setItem("app.appearance.v1", raw);
      for (const fallback of ["light", "dark"] as const) {
        expect(loadAppearance(storage, fallback)).toEqual({ value: fallback, error: expect.any(String) });
      }
      expect(data.get("app.appearance.v1")).toBe(raw);
    });

  it("falls back to dark when no value is saved", () => {
    const { storage } = memory();
    expect(loadAppearance(storage)).toEqual({ value: "dark", error: null });
    expect(loadAppearance(storage, "light")).toEqual({ value: "light", error: null });
  });

  it("surfaces unavailable and throwing storage without blocking launch", () => {
    const blocked = { getItem(): string { throw Error("blocked"); }, setItem() { throw Error("full"); } };
    for (const storage of [null, blocked]) {
      expect(loadAppearance(storage, "light")).toEqual({ value: "light", error: expect.any(String) });
      expect(saveAppearance(storage, "dark")).toBe(false);
    }
  });
});
