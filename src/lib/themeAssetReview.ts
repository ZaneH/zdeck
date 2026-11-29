import {
  MAX_DESCRIPTOR_LICENSE_TEXT_BYTES,
  MAX_THEME_DESCRIPTOR_BYTES,
  VALIDATOR_VERSION,
} from "./themeAssetDescriptor";
import { validateCustomThemeReference, validateThemePackage } from "./themePackage";
import type { CustomThemeReference, ThemePackage } from "./themePackage";

/** Native review limit: one normalized asset per descriptor row. */
export const MAX_REVIEW_ASSETS = 16;

/** Strictly validated `ReviewView`: bounded metadata only, never asset bytes. */
export interface ThemeAssetReviewView {
  reviewId: string;
  package: ThemePackage;
  reference: CustomThemeReference;
  validatorVersion: typeof VALIDATOR_VERSION;
  descriptorDigest: string;
  descriptorBytes: number;
  assetCount: number;
  licenseText: string;
}

export type ThemeReviewErrorCode = "busy" | "stale" | "expired" | "invalid" | "failed" | "unknown";

/** Static, path-free mapping of a native `ReviewError::code()`. */
export interface ThemeReviewFailure {
  code: ThemeReviewErrorCode;
  message: string;
  /** The review is gone; only a fresh review can be installed. */
  newReview: boolean;
  /** An explicit retry on this same review is safe. */
  retry: boolean;
  /** The write may have happened; do not encourage a blind retry. */
  uncertain: boolean;
}

const VIEW_KEYS = [
  "reviewId", "package", "reference", "validatorVersion", "descriptorDigest",
  "descriptorBytes", "assetCount", "licenseText",
] as const;
const encoder = new TextEncoder();
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const byteLength = (value: string) => encoder.encode(value).length;
const wellFormed = (value: string) => !Array.from(value).some((char) => {
  const point = char.codePointAt(0)!;
  return point >= 0xd800 && point <= 0xdfff;
});
const token = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{32}$/.test(value);
const digest = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const integer = (value: unknown, max: number): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
const licenseText = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0
  && byteLength(value) <= MAX_DESCRIPTOR_LICENSE_TEXT_BYTES
  && !value.startsWith("\uFEFF") && !value.includes("\0") && wellFormed(value);

/**
 * Strict parse of the native review view. Unknown keys, identity mismatches and out-of-budget
 * metadata are refused; no path, asset or descriptor bytes are accepted.
 */
export function parseThemeAssetReview(value: unknown): ThemeAssetReviewView | null {
  if (!record(value) || !exact(value, VIEW_KEYS)) return null;
  const packageValue = validateThemePackage(value.package);
  const reference = validateCustomThemeReference(value.reference);
  if (!packageValue || !reference
    || packageValue.id !== reference.id
    || packageValue.version !== reference.version
    || value.validatorVersion !== VALIDATOR_VERSION
    || !token(value.reviewId)
    || !digest(value.descriptorDigest)
    || !integer(value.descriptorBytes, MAX_THEME_DESCRIPTOR_BYTES)
    || value.descriptorBytes < 1
    || !integer(value.assetCount, MAX_REVIEW_ASSETS)
    || !licenseText(value.licenseText)) return null;
  return {
    reviewId: value.reviewId,
    package: packageValue,
    reference,
    validatorVersion: VALIDATOR_VERSION,
    descriptorDigest: value.descriptorDigest,
    descriptorBytes: value.descriptorBytes,
    assetCount: value.assetCount,
    licenseText: value.licenseText,
  };
}

const KNOWN: readonly ThemeReviewErrorCode[] = ["busy", "stale", "expired", "invalid", "failed"];

const INSTALL_MESSAGES = {
  busy: "Another theme review action is already running. Try again in a moment.",
  stale: "This theme review is no longer current. Start a new review.",
  expired: "This theme review has expired. Start a new review.",
  invalid: "This theme archive cannot be installed. It may already be installed or exceed a theme limit.",
  failed: "The install result could not be confirmed. The theme may already be installed. Check Installed themes before starting a new review.",
  unknown: "The install result could not be confirmed. Check Installed themes before starting a new review. Nothing was applied to a deck.",
} as const;

const CANCEL_MESSAGES = {
  busy: "Cancel is unavailable while another theme review action is running. Try again in a moment.",
  stale: "This theme review is no longer current.",
  expired: "This theme review has expired.",
  invalid: "This theme review could not be cancelled. Start a new review.",
  failed: "The theme review could not be cancelled. Check the review and try again.",
  unknown: "The theme review could not be cancelled. Check the review and try again.",
} as const;

/** Map a thrown adapter value to fixed text. Unknown or hostile messages are never shown. */
export function themeReviewFailure(value: unknown, action: "install" | "cancel" = "install"): ThemeReviewFailure {
  const raw = record(value) && typeof value.code === "string" ? value.code : "";
  const code = (KNOWN as readonly string[]).includes(raw) ? raw as ThemeReviewErrorCode : "unknown";
  return {
    code,
    message: action === "install" ? INSTALL_MESSAGES[code] : CANCEL_MESSAGES[code],
    newReview: code === "stale" || code === "expired",
    retry: code === "busy",
    uncertain: code === "failed" || code === "unknown",
  };
}
