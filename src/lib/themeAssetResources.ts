import type { ThemeAsset, ValidatedThemeAssetDescriptor } from "./themeAssetDescriptor";

/** Normalized-asset budget, matching the native preparation limit. */
export const MAX_PREPARED_ASSET_BYTES = 32 * 1024 * 1024;

/** Caller-owned source of normalized bytes (native IPC, authenticated HTTP, or a fixture). */
export type ThemeAssetLoader = (asset: ThemeAsset, signal: AbortSignal) => Promise<Uint8Array>;

export interface PreparedThemeResources {
  css: string;
  dispose(): void;
}

const FAILED = "Theme assets could not be prepared.";
// lightningcss always prints dependency placeholders as url("<placeholder>") in double quotes.
const URL_DEPENDENCY = /url\("([^"]*)"\)/g;

const fail = (): never => { throw new Error(FAILED); };
const active = (signal: AbortSignal) => {
  if (signal.aborted) throw new DOMException("The operation was aborted.", "AbortError");
};

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const hash = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Loads every descriptor asset sequentially, proves each byte length and exact SHA-256 digest,
 * then creates Blob URLs and substitutes only the exact quoted URL dependencies the native
 * printer emitted. No original archive/source bytes, no decoding and no fallback are involved;
 * the isolated frame performs image/font parsing under its blob-only CSP.
 */
export async function prepareThemeResources(
  descriptor: ValidatedThemeAssetDescriptor,
  load: ThemeAssetLoader,
  signal: AbortSignal,
): Promise<PreparedThemeResources> {
  active(signal);
  const assets = new Map<string, ThemeAsset>();
  let declaredTotal = 0;
  for (const asset of descriptor.assets) {
    if (!Number.isSafeInteger(asset.bytes) || asset.bytes < 1 || assets.has(asset.key)) fail();
    declaredTotal += asset.bytes;
    if (declaredTotal > MAX_PREPARED_ASSET_BYTES) fail();
    assets.set(asset.key, asset);
  }

  const byPlaceholder = new Map<string, { assetKey: string; url: string }>();
  for (const binding of descriptor.urls) {
    if (byPlaceholder.has(binding.placeholder) || !assets.has(binding.assetKey)) fail();
    const target = `url("${binding.placeholder}")`;
    if (!descriptor.css.includes(target)) fail();
    byPlaceholder.set(binding.placeholder, { assetKey: binding.assetKey, url: target });
  }
  // Reject a quoted resource this descriptor does not declare; native output never has one.
  for (const match of descriptor.css.matchAll(URL_DEPENDENCY)) {
    if (!byPlaceholder.has(match[1])) fail();
  }

  const created: string[] = [];
  const dispose = () => { created.splice(0).forEach((url) => URL.revokeObjectURL(url)); };
  try {
    const blobs: { key: string; blob: Blob }[] = [];
    let receivedTotal = 0;
    for (const asset of descriptor.assets) {
      active(signal);
      const loaded = await load(asset, signal);
      active(signal);
      if (!(loaded instanceof Uint8Array) || loaded.byteLength !== asset.bytes) fail();
      receivedTotal += loaded.byteLength;
      if (receivedTotal > MAX_PREPARED_ASSET_BYTES) fail();
      // Hash one owned snapshot: the loader's buffer may be shared or mutated after it returns.
      const owned = Uint8Array.from(loaded);
      if ((await sha256Hex(owned)) !== asset.digest) fail();
      active(signal);
      // Descriptor MIME only; bytes are never sniffed or re-decoded here.
      blobs.push({ key: asset.key, blob: new Blob([owned], { type: asset.mime }) });
    }

    active(signal);
    // Every asset is proved before a single URL exists, so a failure leaves no partial surface.
    const urls = new Map<string, string>();
    for (const { key, blob } of blobs) {
      const url = URL.createObjectURL(blob);
      created.push(url);
      urls.set(key, url);
    }

    let css = descriptor.css;
    for (const binding of byPlaceholder.values()) {
      css = css.replaceAll(binding.url, `url("${urls.get(binding.assetKey)!}")`);
    }
    return { css, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
