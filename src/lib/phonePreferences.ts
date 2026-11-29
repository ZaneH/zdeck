import type { StorageLike } from "./types";

const KEY = "deck.phone.showLogo.v1";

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
