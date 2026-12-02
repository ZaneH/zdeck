import { describe, expect, it } from "vitest";
import {
  loadPhoneDisplay,
  loadPhoneLogo,
  loadPhoneSignedOut,
  normalizePhoneDisplay,
  savePhoneDisplay,
  savePhoneLogo,
  savePhoneSignedOut,
} from "../src/lib/phonePreferences";

const memory = () => {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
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

describe("phone display preferences", () => {
  it("defaults both labels on and round-trips page labels independently", () => {
    const storage = memory();
    expect(loadPhoneDisplay(storage)).toEqual({ showPageLabels: true, showSectionLabels: true, edgeToEdge: false, error: null });
    for (const showPageLabels of [false, true]) {
      const preferences = { showPageLabels, showSectionLabels: false, edgeToEdge: false };
      expect(savePhoneDisplay(storage, preferences)).toBe(true);
      expect(JSON.parse(storage.values.get("deck.phone.display.v1")!)).toEqual(preferences);
      expect(loadPhoneDisplay(storage)).toEqual({ ...preferences, error: null });
    }
  });

  it("turns labels off with edge-to-edge, saves immediately, and restores each applied choice", () => {
    const storage = memory();
    let preferences = loadPhoneDisplay(storage);
    for (const [key, value, expected] of [
      ["edgeToEdge", true, { showPageLabels: false, showSectionLabels: false, edgeToEdge: true }],
      ["showSectionLabels", true, { showPageLabels: false, showSectionLabels: false, edgeToEdge: true }],
      ["showPageLabels", true, { showPageLabels: false, showSectionLabels: false, edgeToEdge: true }],
      ["edgeToEdge", false, { showPageLabels: false, showSectionLabels: false, edgeToEdge: false }],
      ["showSectionLabels", true, { showPageLabels: false, showSectionLabels: true, edgeToEdge: false }],
      ["showPageLabels", true, { showPageLabels: true, showSectionLabels: true, edgeToEdge: false }],
    ] as const) {
      const applied = normalizePhoneDisplay({ ...preferences, [key]: value });
      expect(applied).toEqual(expected);
      expect(savePhoneDisplay(storage, applied)).toBe(true);
      expect(JSON.parse(storage.values.get("deck.phone.display.v1")!)).toEqual(expected);
      preferences = loadPhoneDisplay(storage);
      expect(preferences).toEqual({ ...expected, error: null });
    }
  });

  it("normalizes legacy edge=true/labels=true records on load and on every save", () => {
    const storage = memory();
    storage.setItem("deck.phone.display.v1", '{"showSectionLabels":true,"edgeToEdge":true}');
    const restored = loadPhoneDisplay(storage);
    expect(restored).toEqual({ showPageLabels: false, showSectionLabels: false, edgeToEdge: true, error: null });
    expect(savePhoneDisplay(storage, { showPageLabels: true, showSectionLabels: true, edgeToEdge: true })).toBe(true);
    expect(storage.values.get("deck.phone.display.v1")).toBe('{"showPageLabels":false,"showSectionLabels":false,"edgeToEdge":true}');
    expect(loadPhoneDisplay(storage)).toEqual(restored);
  });

  it("migrates existing preferences without changing section or edge choices", () => {
    const storage = memory();
    storage.setItem("deck.phone.display.v1", '{"showSectionLabels":false,"edgeToEdge":false}');
    expect(loadPhoneDisplay(storage)).toEqual({ showPageLabels: true, showSectionLabels: false, edgeToEdge: false, error: null });
  });

  it("rejects malformed records and reports unavailable storage without blocking defaults", () => {
    const malformed = { getItem: () => '{"showSectionLabels":false}', setItem: () => {} };
    const extra = { getItem: () => '{"showSectionLabels":false,"edgeToEdge":true,"secret":"x"}', setItem: () => {} };
    const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    const invalidPage = { getItem: () => '{"showPageLabels":"false","showSectionLabels":true,"edgeToEdge":false}', setItem: () => {} };
    for (const storage of [null, malformed, extra, invalidPage, throwing]) {
      expect(loadPhoneDisplay(storage)).toEqual({
        showPageLabels: true,
        showSectionLabels: true,
        edgeToEdge: false,
        error: expect.any(String),
      });
    }
    expect(savePhoneDisplay(null, { showPageLabels: false, showSectionLabels: false, edgeToEdge: true })).toBe(false);
    expect(savePhoneDisplay(throwing, { showPageLabels: false, showSectionLabels: false, edgeToEdge: true })).toBe(false);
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
