import type { StorageLike } from "./types";

const KEY = "deck.phone.showLogo.v1";
const DISPLAY_KEY = "deck.phone.display.v1";
const SIGNED_OUT_KEY = "deck.phone.signedOut.v1";

export type PhoneDisplayPreferences = {
  showPageLabels: boolean;
  showSectionLabels: boolean;
  removeOuterSpacing: boolean;
  fullWidthBackgrounds: boolean;
};

export type PhoneDisplayPreference = PhoneDisplayPreferences & { error: string | null };

export const PHONE_DISPLAY_DEFAULTS: PhoneDisplayPreferences = {
  showPageLabels: true,
  showSectionLabels: true,
  removeOuterSpacing: false,
  fullWidthBackgrounds: false,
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

export function loadPhoneDisplay(storage: StorageLike | null): PhoneDisplayPreference {
  try {
    if (!storage) throw new Error("Storage unavailable");
    const raw = storage.getItem(DISPLAY_KEY);
    if (raw === null) return { ...PHONE_DISPLAY_DEFAULTS, error: null };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("Invalid preference");
    const value = parsed as Record<string, unknown>;
    const legacy = "edgeToEdge" in value;
    const keys = legacy
      ? ["showPageLabels", "showSectionLabels", "edgeToEdge"]
      : Object.keys(PHONE_DISPLAY_DEFAULTS);
    if (Object.keys(value).some(key => !keys.includes(key))
      || Object.entries(value).some(([, entry]) => typeof entry !== "boolean")
      || typeof value.showSectionLabels !== "boolean"
      || (legacy ? typeof value.edgeToEdge !== "boolean"
        : keys.some(key => typeof value[key] !== "boolean"))) throw new Error("Invalid preference");
    return legacy ? {
      showPageLabels: !value.edgeToEdge && value.showPageLabels !== false,
      showSectionLabels: !value.edgeToEdge && value.showSectionLabels,
      removeOuterSpacing: value.edgeToEdge as boolean,
      fullWidthBackgrounds: value.edgeToEdge as boolean,
      error: null,
    } : { ...(value as PhoneDisplayPreferences), error: null };
  } catch {
    return { ...PHONE_DISPLAY_DEFAULTS, error: "The display preferences could not be loaded. Using the defaults for this session." };
  }
}

export function savePhoneDisplay(storage: StorageLike | null, preferences: PhoneDisplayPreferences): boolean {
  try {
    if (!storage) return false;
    storage.setItem(DISPLAY_KEY, JSON.stringify(preferences));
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
