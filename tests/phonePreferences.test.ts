import { describe, expect, it } from "vitest";
import {
  loadPhoneDisplay,
  loadPhoneLogo,
  loadPhoneSignedOut,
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
  it("defaults to section labels on and edge-to-edge off, then round-trips the combined record", () => {
    const storage = { values: new Map<string, string>(), getItem(key: string) { return this.values.get(key) ?? null; }, setItem(key: string, value: string) { this.values.set(key, value); } };
    expect(loadPhoneDisplay(storage)).toEqual({ showSectionLabels: true, edgeToEdge: false, error: null });
    expect(savePhoneDisplay(storage, { showSectionLabels: false, edgeToEdge: true })).toBe(true);
    expect(storage.values.get("deck.phone.display.v1")).toBe('{"showSectionLabels":false,"edgeToEdge":true}');
    expect(loadPhoneDisplay(storage)).toEqual({ showSectionLabels: false, edgeToEdge: true, error: null });
  });

  it("rejects malformed records and reports unavailable storage without blocking defaults", () => {
    const malformed = { getItem: () => '{"showSectionLabels":false}', setItem: () => {} };
    const extra = { getItem: () => '{"showSectionLabels":false,"edgeToEdge":true,"secret":"x"}', setItem: () => {} };
    const throwing = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    for (const storage of [null, malformed, extra, throwing]) {
      expect(loadPhoneDisplay(storage)).toEqual({
        showSectionLabels: true,
        edgeToEdge: false,
        error: expect.any(String),
      });
    }
    expect(savePhoneDisplay(null, { showSectionLabels: false, edgeToEdge: true })).toBe(false);
    expect(savePhoneDisplay(throwing, { showSectionLabels: false, edgeToEdge: true })).toBe(false);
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
