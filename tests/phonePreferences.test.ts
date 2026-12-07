import { describe, expect, it } from "vitest";
import {
  loadPhoneDisplay,
  loadPhoneLogo,
  loadPhoneName,
  savePhoneName,
  loadPhoneSignedOut,
  PHONE_DISPLAY_DEFAULTS,
  savePhoneDisplay,
  savePhoneLogo,
  savePhoneSignedOut,
} from "../src/lib/phonePreferences";

const memory = () => {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
};

describe("phone name preference", () => {
  it("generates and persists one short name, then restores it on restart", () => {
    const storage = memory();
    const first = loadPhoneName(storage);
    expect(first).toEqual({ name: expect.stringMatching(/^Phone · [A-HJ-NP-Z2-9]{4}$/), error: null });
    expect(storage.values.get("deck.phone.name.v1")).toBe(first.name);
    expect(loadPhoneName(storage)).toEqual(first);
  });

  it("remembers applied custom names, trims whitespace, and preserves the last valid name", () => {
    const storage = memory();
    loadPhoneName(storage);
    expect(savePhoneName(storage, "  Kitchen phone  ")).toBe(true);
    expect(loadPhoneName(storage)).toEqual({ name: "Kitchen phone", error: null });
    for (const name of ["", "  ", "bad\u0007name", "Phone\n", "a".repeat(65), "é".repeat(33)]) {
      expect(savePhoneName(storage, name)).toBe(false);
      expect(loadPhoneName(storage).name).toBe("Kitchen phone");
    }
  });

  it("reports invalid or unreadable storage without overwriting it or blocking launch", () => {
    const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } };
    for (const storage of [null, throwing, ...["", "bad\u0007name", "a".repeat(65)].map(value => ({ getItem: () => value, setItem: () => { throw new Error("must not overwrite"); } }))]) {
      const preference = loadPhoneName(storage);
      expect(preference.name).toMatch(/^Phone · [A-HJ-NP-Z2-9]{4}$/);
      expect(preference.error).toContain("could not be loaded");
    }
    expect(savePhoneName(null, "Kitchen")).toBe(false);
    expect(savePhoneName(throwing, "Kitchen")).toBe(false);
  });

  it("reports first-load write failures and does not silently lose a saved name", () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error("full"); } };
    expect(loadPhoneName(storage)).toEqual({ name: expect.stringMatching(/^Phone · [A-HJ-NP-Z2-9]{4}$/), error: expect.stringContaining("not saved") });
    expect(loadPhoneName({ ...storage, getItem: () => "Saved phone" })).toEqual({ name: "Saved phone", error: null });
  });
});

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

describe("phone display preferences", () => {
  it("defaults both labels on and round-trips page labels independently", () => {
    const storage = memory();
    expect(loadPhoneDisplay(storage)).toEqual({ ...PHONE_DISPLAY_DEFAULTS, error: null });
    for (const showPageLabels of [false, true]) {
      const preferences = { ...PHONE_DISPLAY_DEFAULTS, showPageLabels, showSectionLabels: false };
      expect(savePhoneDisplay(storage, preferences)).toBe(true);
      expect(JSON.parse(storage.values.get("deck.phone.display.v1")!)).toEqual(preferences);
      expect(loadPhoneDisplay(storage)).toEqual({ ...preferences, error: null });
    }
  });

  it("round-trips every layout combination without changing label choices", () => {
    const storage = memory();
    for (const removeOuterSpacing of [false, true]) {
      for (const fullWidthBackgrounds of [false, true]) {
        for (const showPageLabels of [false, true]) {
          for (const showSectionLabels of [false, true]) {
            const preferences = { removeOuterSpacing, fullWidthBackgrounds, showPageLabels, showSectionLabels };
            expect(savePhoneDisplay(storage, preferences)).toBe(true);
            expect(JSON.parse(storage.values.get("deck.phone.display.v1")!)).toEqual(preferences);
            expect(loadPhoneDisplay(storage)).toEqual({ ...preferences, error: null });
          }
        }
      }
    }
  });

  it("rejects malformed records and reports unavailable storage without blocking defaults", () => {
    const malformed = { getItem: () => '{"showSectionLabels":false}', setItem: () => {} };
    const extra = { getItem: () => JSON.stringify({ ...PHONE_DISPLAY_DEFAULTS, secret: "x" }), setItem: () => {} };
    const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    const invalidPage = { getItem: () => JSON.stringify({ ...PHONE_DISPLAY_DEFAULTS, showPageLabels: "false" }), setItem: () => {} };
    const missingLayout = { getItem: () => '{"showPageLabels":true,"showSectionLabels":true,"removeOuterSpacing":false}', setItem: () => {} };
    const invalidLayout = { getItem: () => JSON.stringify({ ...PHONE_DISPLAY_DEFAULTS, fullWidthBackgrounds: "true" }), setItem: () => {} };
    for (const storage of [null, malformed, extra, invalidPage, missingLayout, invalidLayout, throwing]) {
      expect(loadPhoneDisplay(storage)).toEqual({ ...PHONE_DISPLAY_DEFAULTS, error: expect.any(String) });
    }
    expect(savePhoneDisplay(null, PHONE_DISPLAY_DEFAULTS)).toBe(false);
    expect(savePhoneDisplay(throwing, PHONE_DISPLAY_DEFAULTS)).toBe(false);
  });
});

describe("phone signed-out intent", () => {
  it("round-trips only the non-secret local intent", () => {
    const storage = memory();
    expect(loadPhoneSignedOut(storage)).toBe(false);
    expect(savePhoneSignedOut(storage, true)).toBe(true);
    expect(loadPhoneSignedOut(storage)).toBe(true);
    expect(storage.values).toEqual(new Map([["deck.phone.signedOut.v1", "true"]]));
    expect(savePhoneSignedOut(storage, false)).toBe(true);
    expect(loadPhoneSignedOut(storage)).toBe(false);
  });

  it("defaults to signed in when storage is missing, blocked or failing", () => {
    const failing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("full"); } };
    expect(loadPhoneSignedOut(null)).toBe(false);
    expect(loadPhoneSignedOut(failing)).toBe(false);
    expect(savePhoneSignedOut(null, true)).toBe(false);
    expect(savePhoneSignedOut(failing, true)).toBe(false);
  });
});
