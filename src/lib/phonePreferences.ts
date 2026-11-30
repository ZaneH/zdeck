import type { StorageLike } from "./types";

const KEY = "deck.phone.showLogo.v1";
const SIGNED_OUT_KEY = "deck.phone.signedOut.v1";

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

/** Non-secret local intent only; the HttpOnly cookie and desktop approval remain. */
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
