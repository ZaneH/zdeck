import type { StorageLike } from "./types";

const KEY = "deck.phone.showLogo.v1";
const DISPLAY_KEY = "deck.phone.display.v1";
const SIGNED_OUT_KEY = "deck.phone.signedOut.v1";

export type PhoneDisplayPreferences = {
  showPageLabels: boolean;
  showSectionLabels: boolean;
  edgeToEdge: boolean;
};

export type PhoneDisplayPreference = PhoneDisplayPreferences & { error: string | null };

export const PHONE_DISPLAY_DEFAULTS: PhoneDisplayPreferences = {
  showPageLabels: true,
  showSectionLabels: true,
  edgeToEdge: false,
};

export function loadPhoneLogo(storage: StorageLike | null): { showLogo: boolean; error: string | null } {
  try {
    if (!storage) throw new Error("Storage unavailable");
    const value = storage.getItem(KEY);
    if (value !== null && value !== "true" && value !== "false") throw new Error("Invalid preference");
    return { showLogo: value !== "false", error: null };
  } catch {
    return { showLogo: true, error: "The logo preference could not be loaded. Using the default for this session." };
  }
}

export function savePhoneLogo(storage: StorageLike | null, showLogo: boolean): boolean {
  try {
    if (!storage) return false;
    storage.setItem(KEY, String(showLogo));
    return true;
  } catch { return false; }
}

export function normalizePhoneDisplay(preferences: PhoneDisplayPreferences): PhoneDisplayPreferences {
  return {
    showPageLabels: !preferences.edgeToEdge && preferences.showPageLabels,
    showSectionLabels: !preferences.edgeToEdge && preferences.showSectionLabels,
    edgeToEdge: preferences.edgeToEdge,
  };
}

export function loadPhoneDisplay(storage: StorageLike | null): PhoneDisplayPreference {
  try {
    if (!storage) throw new Error("Storage unavailable");
    const raw = storage.getItem(DISPLAY_KEY);
    if (raw === null) return { ...PHONE_DISPLAY_DEFAULTS, error: null };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)
      || Object.keys(parsed).some(key => !["showPageLabels", "showSectionLabels", "edgeToEdge"].includes(key))
      || ("showPageLabels" in parsed && typeof parsed.showPageLabels !== "boolean")
      || typeof (parsed as Record<string, unknown>).showSectionLabels !== "boolean"
      || typeof (parsed as Record<string, unknown>).edgeToEdge !== "boolean") {
      throw new Error("Invalid preference");
    }
    const value = { showPageLabels: true, ...parsed } as PhoneDisplayPreferences;
    return { ...normalizePhoneDisplay(value), error: null };
  } catch {
    return { ...PHONE_DISPLAY_DEFAULTS, error: "The display preferences could not be loaded. Using the defaults for this session." };
  }
}

export function savePhoneDisplay(storage: StorageLike | null, preferences: PhoneDisplayPreferences): boolean {
  try {
    if (!storage) return false;
    storage.setItem(DISPLAY_KEY, JSON.stringify(normalizePhoneDisplay(preferences)));
    return true;
  } catch { return false; }
}

/** Non-secret intent only; the HttpOnly cookie and desktop approval still decide access. */
export function loadPhoneSignedOut(storage: StorageLike | null): boolean {
  try { return storage?.getItem(SIGNED_OUT_KEY) === "true"; }
  catch { return false; }
}

export function savePhoneSignedOut(storage: StorageLike | null, signedOut: boolean): boolean {
  try {
    if (!storage) return false;
    storage.setItem(SIGNED_OUT_KEY, String(signedOut));
    return true;
  } catch { return false; }
}
