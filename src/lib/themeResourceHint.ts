import { MAX_THEME_DESCRIPTOR_BYTES, VALIDATOR_VERSION } from "./themeAssetDescriptor";
import type { CustomThemeReference } from "./themePackage";

/** Exact descriptor identity published by a ready native archive. No bytes or CSS. */
export interface NativeThemeDescriptorHint {
  validatorVersion: typeof VALIDATOR_VERSION;
  descriptorDigest: string;
  descriptorBytes: number;
}

/** One prepared theme's reference plus the hint needed to fetch its descriptor. */
export interface PreparedThemeHint {
  reference: CustomThemeReference;
  descriptorHint: NativeThemeDescriptorHint;
}

const HINT_KEYS = ["validatorVersion", "descriptorDigest", "descriptorBytes"] as const;
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const exact = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));

/** Strict parse shared by the native catalog and the phone wire; no Tauri runtime import. */
export function parseNativeThemeDescriptorHint(value: unknown): NativeThemeDescriptorHint | null {
  if (!record(value) || !exact(value, HINT_KEYS)) return null;
  const { validatorVersion, descriptorDigest, descriptorBytes } = value;
  if (validatorVersion !== VALIDATOR_VERSION
    || typeof descriptorDigest !== "string" || !/^[a-f0-9]{64}$/.test(descriptorDigest)
    || typeof descriptorBytes !== "number" || !Number.isSafeInteger(descriptorBytes)
    || descriptorBytes < 1 || descriptorBytes > MAX_THEME_DESCRIPTOR_BYTES) return null;
  return { validatorVersion: VALIDATOR_VERSION, descriptorDigest, descriptorBytes };
}
