import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { nativeAvailable } from "./native";
import { MAX_THEME_PACKAGE_BYTES, parseThemePackageBytes } from "./themePackage";

/** Native theme-link review. The source is an uninstalled preview, never an apply. */
export interface ThemeLinkReview {
  reviewId: string;
  id: string;
  version: string;
  sha256: string;
}

export interface ThemeLinkView {
  busy: boolean;
  review: ThemeLinkReview | null;
  source: string | null;
  error: string | null;
}

export const EMPTY_THEME_LINK: ThemeLinkView = { busy: false, review: null, source: null, error: null };

const encoder = new TextEncoder();
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const token = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
const themeId = (value: unknown): value is string => typeof value === "string" && /^[a-z][a-z0-9-]{0,63}$/.test(value);
const version = (value: unknown): value is string => typeof value === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(value);
const sha256 = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const bounded = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);

function validReview(value: unknown): value is ThemeLinkReview {
  return record(value) && exact(value, ["reviewId", "id", "version", "sha256"])
    && token(value.reviewId) && themeId(value.id) && version(value.version) && sha256(value.sha256);
}

/** Strict native reply validation; linked source must parse and match the exact identity. */
export function parseThemeLinkView(value: unknown): ThemeLinkView | null {
  if (!record(value) || !exact(value, ["busy", "review", "source", "error"]) || typeof value.busy !== "boolean") return null;
  const review = value.review === null ? null : validReview(value.review) ? value.review : undefined;
  if (review === undefined) return null;
  if (value.error !== null && !bounded(value.error, 600)) return null;
  if (value.source !== null) {
    if (typeof value.source !== "string" || !review || value.error !== null) return null;
    const bytes = encoder.encode(value.source);
    if (bytes.length > MAX_THEME_PACKAGE_BYTES) return null;
    const pkg = parseThemePackageBytes(bytes);
    if (!pkg || pkg.id !== review.id || pkg.version !== review.version) return null;
  }
  if (value.busy && (!review || value.source !== null || value.error !== null)) return null;
  if (!review && (value.busy || value.source !== null)) return null;
  if (review && !value.busy && value.source === null && value.error === null) return null;
  return { busy: value.busy, review, source: value.source, error: value.error };
}

function requireNative(): void {
  if (!nativeAvailable()) throw new Error("Theme install links are available only in the desktop app.");
}

export async function themeLinkView(): Promise<ThemeLinkView> {
  requireNative();
  const view = parseThemeLinkView(await invoke<unknown>("theme_link_view"));
  if (!view) throw new Error("The native theme link review is unavailable. Dismiss it and open the link again.");
  return view;
}

export async function themeLinkDismiss(reviewId: string | null): Promise<void> {
  requireNative();
  if (reviewId !== null && !token(reviewId)) throw new Error("This theme link is no longer current.");
  if (await invoke<unknown>("theme_link_dismiss", { reviewId }) !== null) {
    throw new Error("The theme link could not be dismissed. Open the link again.");
  }
}

export async function themeLinkRetry(reviewId: string): Promise<void> {
  requireNative();
  if (!token(reviewId)) throw new Error("This theme link is no longer current.");
  if (await invoke<unknown>("theme_link_retry", { reviewId }) !== null) {
    throw new Error("The theme link could not be retried. Open the link again.");
  }
}

export function themeLinkListen(onChange: () => void): Promise<() => void> {
  if (!nativeAvailable()) return Promise.resolve(() => {});
  return listen("theme-link-changed", onChange);
}

/** Native messages are fixed guidance; anything else stays generic. */
export function themeLinkError(error: unknown): string {
  const raw = typeof error === "string"
    ? error
    : record(error) && typeof error.message === "string"
      ? error.message
      : "";
  const cleaned = raw.replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "The theme link could not be reviewed. Open the link again.").slice(0, 600);
}
