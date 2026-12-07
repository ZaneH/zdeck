import type { StorageLike } from "./types";

const KEY = "deck.phone.showLogo.v1";
const DISPLAY_KEY = "deck.phone.display.v1";
const NAME_KEY = "deck.phone.name.v1";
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
    const keys = Object.keys(PHONE_DISPLAY_DEFAULTS);
    if (Object.keys(value).length !== keys.length
      || keys.some(key => typeof value[key] !== "boolean")) throw new Error("Invalid preference");
    return { ...(value as PhoneDisplayPreferences), error: null };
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

/** Returns a user-facing error, or null when the name is acceptable. */
export function validateDeviceName(name: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "Enter a device name.";
  if (/[\p{Cc}\p{Cf}]/u.test(name)) {
    return "Device names cannot contain control characters.";
  }
  if (new TextEncoder().encode(trimmed).length > 64) {
    return "Use a shorter device name.";
  }
  return null;
}

export function savePhoneName(storage: StorageLike | null, name: string): boolean {
  if (validateDeviceName(name)) return false;
  try {
    if (!storage) return false;
    storage.setItem(NAME_KEY, name.trim());
    return true;
  } catch { return false; }
}

export function loadPhoneName(storage: StorageLike | null): { name: string; error: string | null } {
  let error: string | null = null;
  try {
    if (!storage) throw new Error("Storage unavailable");
    const saved = storage.getItem(NAME_KEY);
    if (saved !== null) {
      if (validateDeviceName(saved)) throw new Error("Invalid preference");
      return { name: saved.trim(), error: null };
    }
  } catch {
    error = "The device name could not be loaded. Using a temporary name for this session.";
  }
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const name = "Phone · " + Array.from({ length: 4 }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join("");
  if (!error && !savePhoneName(storage, name)) {
    error = "The device name was not saved. It only applies for this session.";
  }
  return { name, error };
}
