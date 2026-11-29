import { describe, expect, it } from "vitest";
import { loadPhoneLogo, savePhoneLogo } from "../src/lib/phonePreferences";

const memory = () => {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
};

describe("phone logo preference", () => {
  it("defaults on and restores each applied choice on the next load", () => {
    const storage = memory();
    expect(loadPhoneLogo(storage)).toEqual({ showLogo: true, error: null });
    for (const showLogo of [false, true]) {
      expect(savePhoneLogo(storage, showLogo)).toBe(true);
      expect(loadPhoneLogo(storage)).toEqual({ showLogo, error: null });
    }
  });

  it("keeps launch safe and reports missing, corrupt, or failing storage", () => {
    const failing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } };
    const corrupt = { ...memory(), getItem: () => "hidden" };
    for (const storage of [null, failing, corrupt]) {
      expect(loadPhoneLogo(storage)).toMatchObject({ showLogo: true, error: expect.any(String) });
    }
    expect(savePhoneLogo(null, false)).toBe(false);
    expect(savePhoneLogo(failing, false)).toBe(false);
  });
});
