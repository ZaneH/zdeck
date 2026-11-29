import type { StorageLike } from "./types";

const KEY = "app.appearance.v1";
export type AppAppearance = "light" | "dark";

export function loadAppearance(storage: StorageLike | null, fallback: AppAppearance = "dark"): { value: AppAppearance; error: string | null } {
  try {
    if (!storage) throw new Error("Storage unavailable");
    const raw = storage.getItem(KEY);
    if (raw === null) return { value: fallback, error: null };
    const value: unknown = JSON.parse(raw);
    if (value !== "light" && value !== "dark") throw new Error("Invalid app appearance");
    return { value, error: null };
  } catch {
    return { value: fallback, error: "App appearance could not be loaded. Using the app theme for this session." };
  }
}

export function saveAppearance(storage: StorageLike | null, value: AppAppearance): boolean {
  try {
    if (!storage) return false;
    storage.setItem(KEY, JSON.stringify(value));
    return true;
  } catch { return false; }
}
