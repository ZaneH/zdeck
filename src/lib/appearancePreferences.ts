import { invoke } from "@tauri-apps/api/core";
import type { StorageLike } from "./types";

const KEY = "app.appearance.v1";
export type AppAppearance = "light" | "dark";
export type SubwayAppearance = AppAppearance | "match";
const SUBWAY_KEY = "app.subwayAppearance.v1";

export function resolveSubwayAppearance(value: SubwayAppearance, app: AppAppearance): AppAppearance {
  return value === "match" ? app : value;
}

export function loadSubwayAppearance(storage: StorageLike | null): { value: SubwayAppearance; error: string | null } {
  try {
    if (!storage) throw new Error("Storage unavailable");
    const raw = storage.getItem(SUBWAY_KEY);
    const value: unknown = raw === null ? "light" : JSON.parse(raw);
    if (value !== "light" && value !== "dark" && value !== "match") throw new Error("Invalid Subway appearance");
    return { value, error: null };
  } catch {
    return { value: "light", error: "Subway appearance could not be loaded. Using Light for this session." };
  }
}

export function saveSubwayAppearance(storage: StorageLike | null, value: SubwayAppearance): boolean {
  try {
    if (!storage) return false;
    storage.setItem(SUBWAY_KEY, JSON.stringify(value));
    return true;
  } catch { return false; }
}

let publication: Promise<unknown> = Promise.resolve();
/** Serialize changes so a slower earlier save cannot leave phones on a stale tone. */
export function publishSubwayAppearance(tone: AppAppearance): Promise<string | null> {
  const next = publication.then(() => invoke<string | null>("theme_set_subway_tone", { tone }));
  publication = next.catch(() => {}); // The caller receives and displays the original rejection.
  return next;
}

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
