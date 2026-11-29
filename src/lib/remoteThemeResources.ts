import type { NativeThemeDescriptorHint } from "./nativeThemeResources";
import {
  MAX_THEME_DESCRIPTOR_BYTES,
  VALIDATOR_VERSION,
  verifyThemeAssetDescriptorBytes,
} from "./themeAssetDescriptor";
import type { ThemeAsset, ValidatedThemeAssetDescriptor } from "./themeAssetDescriptor";
import { MAX_PREPARED_ASSET_BYTES } from "./themeAssetResources";
import type { ThemeAssetLoader } from "./themeAssetResources";
import { validateCustomThemeReference } from "./themePackage";
import type { CustomThemeReference } from "./themePackage";

/** Sanitized remote theme-resource failures. HTTP status, URL and cookies are never included. */
export const REMOTE_THEME_RESOURCE_ERROR_CODES = ["authorization", "unavailable", "invalid"] as const;
export type RemoteThemeResourceErrorCode = (typeof REMOTE_THEME_RESOURCE_ERROR_CODES)[number];

const MESSAGES: Record<RemoteThemeResourceErrorCode, string> = {
  authorization: "This device is not authorized to load theme resources.",
  unavailable: "Theme resources are not available from the desktop.",
  invalid: "The desktop sent an invalid theme resource.",
};

export class RemoteThemeResourceError extends Error {
  readonly code: RemoteThemeResourceErrorCode;

  constructor(code: RemoteThemeResourceErrorCode) {
    super(MESSAGES[code]);
    this.name = "RemoteThemeResourceError";
    this.code = code;
  }
}

// The server rejects any percent spelling as non-canonical, so tokens are concatenated as-is.
const PATH_TOKEN = /^[A-Za-z0-9._+-]+$/;
const DIGEST = /^[a-f0-9]{64}$/;
const CONTENT_LENGTH = /^[0-9]+$/;
const ASSET_KEY = /^a(?:[0-9]|1[0-5])$/;
const ASSET_MIMES = new Set(["image/png", "font/ttf", "font/otf"]);

function cancelBody(response: Response): void {
  void response.body?.cancel().catch(() => undefined);
}
// The server answers descriptor reads with `application/json; charset=utf-8`.
const DESCRIPTOR_MIME = "application/json";

interface Pinned {
  reference: CustomThemeReference;
  validatorVersion: typeof VALIDATOR_VERSION;
  descriptorDigest: string;
  descriptorBytes: number;
}

const invalid = () => new RemoteThemeResourceError("invalid");
const unavailable = () => new RemoteThemeResourceError("unavailable");
const aborted = () => new DOMException("The operation was aborted.", "AbortError");
const active = (signal?: AbortSignal) => { if (signal?.aborted) throw aborted(); };
const isAbort = (value: unknown) =>
  typeof value === "object" && value !== null && (value as { name?: unknown }).name === "AbortError";

/** Owned clone of the reference and hint. A later caller mutation cannot widen the request. */
function pin(reference: CustomThemeReference, hint: NativeThemeDescriptorHint): Pinned {
  const owned = validateCustomThemeReference(reference);
  if (!owned || !PATH_TOKEN.test(owned.id) || !PATH_TOKEN.test(owned.version)
    || !PATH_TOKEN.test(owned.digest)) throw invalid();
  if (hint.validatorVersion !== VALIDATOR_VERSION || !PATH_TOKEN.test(hint.validatorVersion)
    || !DIGEST.test(hint.descriptorDigest)
    || !Number.isSafeInteger(hint.descriptorBytes)
    || hint.descriptorBytes < 1 || hint.descriptorBytes > MAX_THEME_DESCRIPTOR_BYTES) {
    throw invalid();
  }
  return {
    reference: owned,
    validatorVersion: VALIDATOR_VERSION,
    descriptorDigest: hint.descriptorDigest,
    descriptorBytes: hint.descriptorBytes,
  };
}

const descriptorPath = (pinned: Pinned) =>
  `/api/v1/theme-resources/${pinned.reference.id}/${pinned.reference.version}`
  + `/${pinned.reference.digest}/${pinned.validatorVersion}/${pinned.descriptorDigest}/descriptor`;

const assetPath = (pinned: Pinned, key: string) =>
  `/api/v1/theme-resources/${pinned.reference.id}/${pinned.reference.version}`
  + `/${pinned.reference.digest}/${pinned.validatorVersion}/${pinned.descriptorDigest}/assets/${key}`;

/**
 * One same-origin credential-bearing GET. Only the status is inspected on failure: the error
 * body is never read, logged or turned into a message.
 */
async function request(path: string, signal?: AbortSignal): Promise<Response> {
  active(signal);
  let response: Response;
  try {
    response = await fetch(path, {
      method: "GET",
      credentials: "same-origin",
      mode: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal,
    });
  } catch (error) {
    if (isAbort(error) || signal?.aborted) throw aborted();
    throw unavailable();
  }
  try {
    active(signal);
    if (response.status === 401 || response.status === 403) {
      throw new RemoteThemeResourceError("authorization");
    }
    if (!response.ok) throw unavailable();
    return response;
  } catch (error) {
    cancelBody(response);
    throw error;
  }
}

/** Base MIME only: parameters are allowed, case and surrounding space are ignored. */
function baseMime(value: string | null): string | null {
  if (value === null || value.length > 256) return null;
  const base = value.split(";")[0].trim().toLowerCase();
  return base.length > 0 ? base : null;
}

/** An absent length is allowed; a present one must be exactly the declared byte count. */
function checkContentLength(response: Response, expected: number): void {
  const value = response.headers.get("content-length");
  if (value === null) return;
  if (!CONTENT_LENGTH.test(value) || Number(value) !== expected) throw invalid();
}

/**
 * Reads exactly `expected` bytes into a pre-sized owned buffer. The reader is cancelled on every
 * exit, so a mismatched or aborted response releases its stream instead of draining it.
 */
async function readExact(
  body: ReadableStream<Uint8Array> | null,
  expected: number,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!body) throw invalid();
  const reader = body.getReader();
  const bytes = new Uint8Array(expected);
  // Cancelling the reader unblocks a pending read on abort.
  const release = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", release, { once: true });
  let received = 0;
  try {
    for (;;) {
      active(signal);
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (isAbort(error) || signal?.aborted) throw aborted();
        throw unavailable();
      }
      if (signal?.aborted) throw aborted();
      if (chunk.done) break;
      const value = chunk.value;
      if (!(value instanceof Uint8Array)) throw invalid();
      if (value.byteLength === 0) continue;
      // Own copy into the pinned-size buffer; overflow is refused before allocating more.
      if (value.byteLength > expected - received) throw invalid();
      bytes.set(value, received);
      received += value.byteLength;
    }
    if (received !== expected) throw invalid();
    active(signal);
    return bytes;
  } finally {
    signal?.removeEventListener("abort", release);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/**
 * Strict relative path: the reference, validator and digest are grammar-checked above, and the
 * fetch never takes an endpoint, origin or URL from a snapshot or caller.
 */
export async function loadRemoteThemeDescriptor(
  reference: CustomThemeReference,
  hint: NativeThemeDescriptorHint,
  signal?: AbortSignal,
): Promise<ValidatedThemeAssetDescriptor> {
  const pinned = pin(reference, hint);
  const response = await request(descriptorPath(pinned), signal);
  try {
    if (baseMime(response.headers.get("content-type")) !== DESCRIPTOR_MIME) throw invalid();
    checkContentLength(response, pinned.descriptorBytes);
  } catch (error) {
    cancelBody(response);
    throw error;
  }
  const bytes = await readExact(response.body, pinned.descriptorBytes, signal);
  active(signal);
  // One hash over the exact bytes; the expected descriptor digest is proved here only.
  const descriptor = await verifyThemeAssetDescriptorBytes(
    bytes,
    { ...pinned.reference },
    pinned.descriptorDigest,
  );
  active(signal);
  if (!descriptor || descriptor.validatorVersion !== pinned.validatorVersion) throw invalid();
  return descriptor;
}

interface PinnedAsset {
  digest: string;
  mime: string;
  bytes: number;
}

/**
 * Pins the descriptor's exact asset metadata and returns a loader that fetches only those keys
 * from the same relative route. SHA-256 is left to `prepareThemeResources`, which hashes each
 * payload exactly once.
 */
export function createRemoteThemeAssetLoader(
  reference: CustomThemeReference,
  hint: NativeThemeDescriptorHint,
  descriptor: ValidatedThemeAssetDescriptor,
): ThemeAssetLoader {
  const pinned = pin(reference, hint);
  const owned = validateCustomThemeReference(descriptor.reference);
  if (!owned
    || owned.id !== pinned.reference.id
    || owned.version !== pinned.reference.version
    || owned.digest !== pinned.reference.digest
    || descriptor.validatorVersion !== pinned.validatorVersion) throw invalid();

  const assets = new Map<string, PinnedAsset>();
  let total = 0;
  for (const asset of descriptor.assets) {
    if (assets.has(asset.key) || !ASSET_KEY.test(asset.key) || !ASSET_MIMES.has(asset.mime)
      || !DIGEST.test(asset.digest) || !Number.isSafeInteger(asset.bytes)
      || asset.bytes < 1 || asset.bytes > MAX_PREPARED_ASSET_BYTES) throw invalid();
    total += asset.bytes;
    if (total > MAX_PREPARED_ASSET_BYTES) throw invalid();
    assets.set(asset.key, Object.freeze({ digest: asset.digest, mime: asset.mime, bytes: asset.bytes }));
  }

  return async (asset: ThemeAsset, signal: AbortSignal): Promise<Uint8Array> => {
    const known = assets.get(asset?.key);
    if (!known || asset.digest !== known.digest || asset.mime !== known.mime
      || asset.bytes !== known.bytes) throw invalid();
    const response = await request(assetPath(pinned, asset.key), signal);
    try {
      if (baseMime(response.headers.get("content-type")) !== known.mime) throw invalid();
      checkContentLength(response, known.bytes);
    } catch (error) {
      cancelBody(response);
      throw error;
    }
    // The returned buffer is fresh and length-checked; hashing belongs to preparation.
    return readExact(response.body, known.bytes, signal);
  };
}
