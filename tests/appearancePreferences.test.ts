import { describe, expect, it } from "vitest";
import { loadAppearance, saveAppearance } from "../src/lib/appearancePreferences";

const memory = () => {
  const data = new Map<string, string>();
  return { data, storage: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } } };
};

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
