import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockInstance } from "vitest";
import fixture from "./fixtures/theme-packages/midnight-maze.json";
import {
  MAX_THEME_DESCRIPTOR_BYTES,
  VALIDATOR_VERSION,
  parseThemeAssetDescriptorBytes,
} from "../src/lib/themeAssetDescriptor";
import type { ValidatedThemeAssetDescriptor } from "../src/lib/themeAssetDescriptor";
import type { NativeThemeDescriptorHint } from "../src/lib/nativeThemeResources";
import {
  RemoteThemeResourceError,
  createRemoteThemeAssetLoader,
  loadRemoteThemeDescriptor,
} from "../src/lib/remoteThemeResources";
import { prepareThemeResources } from "../src/lib/themeAssetResources";
import { validateThemePackage, type CustomThemeReference } from "../src/lib/themePackage";
import { presentationProfiles } from "../src/lib/themePresentation";

const encoder = new TextEncoder();
const packageValue = validateThemePackage(fixture)!;
const REFERENCE: CustomThemeReference = {
  id: packageValue.id,
  version: packageValue.version,
  digest: "b".repeat(64),
};
const PLACEHOLDER = "aBcD01";
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0xff]);

async function sha256(bytes: Uint8Array): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

const IMAGE_DIGEST = await sha256(IMAGE_BYTES);
const descriptorValue = {
  schema: 1,
  reference: { ...REFERENCE },
  validatorVersion: VALIDATOR_VERSION,
  package: structuredClone(packageValue),
  presentation: structuredClone(presentationProfiles.glass),
  css: `.deck{background:url("${PLACEHOLDER}")}`,
  urls: [{ placeholder: PLACEHOLDER, assetKey: "a0" }],
  assets: [{
    key: "a0", kind: "image", mime: "image/png", digest: IMAGE_DIGEST,
    bytes: IMAGE_BYTES.byteLength, width: 8, height: 8, license: "MIT",
  }],
  licenseText: "MIT\n",
};
const DESCRIPTOR_BYTES = encoder.encode(JSON.stringify(descriptorValue));
const DESCRIPTOR_DIGEST = await sha256(DESCRIPTOR_BYTES);
const DESCRIPTOR = parseThemeAssetDescriptorBytes(DESCRIPTOR_BYTES, REFERENCE)!;
const HINT: NativeThemeDescriptorHint = {
  validatorVersion: VALIDATOR_VERSION,
  descriptorDigest: DESCRIPTOR_DIGEST,
  descriptorBytes: DESCRIPTOR_BYTES.byteLength,
};
const PREFIX = `/api/v1/theme-resources/${REFERENCE.id}/${REFERENCE.version}/${REFERENCE.digest}`
  + `/${VALIDATOR_VERSION}/${DESCRIPTOR_DIGEST}`;
const DESCRIPTOR_PATH = `${PREFIX}/descriptor`;
const ASSET_PATH = `${PREFIX}/assets/a0`;

const fetchMock = vi.fn();
let createUrl: MockInstance<typeof URL.createObjectURL>;
let revokeUrl: MockInstance<typeof URL.revokeObjectURL>;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  createUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:remote-asset");
  revokeUrl = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A body that yields `chunks`, optionally never closing so only an abort can end it. */
function streamed(
  chunks: Uint8Array[],
  options: { cancel?: () => void; open?: boolean } = {},
): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index++]);
        return;
      }
      if (options.open) return new Promise(() => undefined);
      controller.close();
    },
    cancel() { options.cancel?.(); },
  });
}

function response(
  body: Uint8Array | ReadableStream<Uint8Array> | null,
  headers: Record<string, string> = {},
  status = 200,
): Response {
  return new Response(body as BodyInit | null, {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  });
}

const descriptorResponse = (bytes = DESCRIPTOR_BYTES, headers: Record<string, string> = {}) =>
  response(bytes, { "content-length": String(bytes.byteLength), ...headers });

const assetResponse = (
  bytes: Uint8Array | ReadableStream<Uint8Array> = IMAGE_BYTES,
  headers: Record<string, string> = {},
) => response(bytes, {
  "content-type": "image/png",
  ...(bytes instanceof Uint8Array ? { "content-length": String(bytes.byteLength) } : {}),
  ...headers,
});

const load = (hint: NativeThemeDescriptorHint = HINT, signal?: AbortSignal) =>
  loadRemoteThemeDescriptor(REFERENCE, hint, signal);

describe("remote theme descriptor", () => {
  it("cancels bodies rejected by status or headers without draining them", async () => {
    for (const [status, headers] of [
      [403, {}],
      [200, { "content-type": "text/html" }],
      [200, { "content-length": "999999999" }],
    ] as const) {
      const cancel = vi.fn();
      const body = streamed([], { cancel, open: true });
      fetchMock.mockResolvedValueOnce(response(body, headers, status));
      await expect(load()).rejects.toBeInstanceOf(RemoteThemeResourceError);
      expect(cancel).toHaveBeenCalledOnce();
      expect(body.locked).toBe(false);
    }
  });
  it("loads the pinned descriptor and feeds prepareThemeResources exact bytes", async () => {
    fetchMock.mockResolvedValueOnce(descriptorResponse());
    const descriptor = await load();
    expect(descriptor).toEqual(DESCRIPTOR);
    expect(fetchMock.mock.calls[0][0]).toBe(DESCRIPTOR_PATH);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: "GET",
      credentials: "same-origin",
      mode: "same-origin",
      cache: "no-store",
      redirect: "error",
    });

    const loader = createRemoteThemeAssetLoader(REFERENCE, HINT, descriptor);
    fetchMock.mockResolvedValueOnce(assetResponse(streamed([Uint8Array.from(IMAGE_BYTES)])));
    const prepared = await prepareThemeResources(descriptor, loader, new AbortController().signal);
    expect(prepared.css).toContain('url("blob:remote-asset")');
    expect(fetchMock.mock.calls[1][0]).toBe(ASSET_PATH);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(new Uint8Array(await (createUrl.mock.calls[0][0] as Blob).arrayBuffer())).toEqual(IMAGE_BYTES);
    prepared.dispose();
    expect(revokeUrl).toHaveBeenCalledWith("blob:remote-asset");
  });

  it("accepts a missing content-length but still reads exactly the pinned bytes", async () => {
    fetchMock.mockResolvedValueOnce(response(DESCRIPTOR_BYTES));
    await expect(load()).resolves.toEqual(DESCRIPTOR);
  });

  it("accepts parameterised, differently cased descriptor content types", async () => {
    fetchMock.mockResolvedValueOnce(descriptorResponse(DESCRIPTOR_BYTES, {
      "content-type": " Application/JSON ;charset=UTF-8",
    }));
    await expect(load()).resolves.toEqual(DESCRIPTOR);
  });

  it("rejects wrong content type, declared length and body length", async () => {
    fetchMock.mockResolvedValueOnce(descriptorResponse(DESCRIPTOR_BYTES, { "content-type": "text/html" }));
    await expect(load()).rejects.toMatchObject({ code: "invalid" });

    fetchMock.mockResolvedValueOnce(descriptorResponse(DESCRIPTOR_BYTES, {
      "content-length": String(DESCRIPTOR_BYTES.byteLength + 1),
    }));
    await expect(load()).rejects.toMatchObject({ code: "invalid" });

    fetchMock.mockResolvedValueOnce(descriptorResponse(DESCRIPTOR_BYTES, { "content-length": "1e3" }));
    await expect(load()).rejects.toMatchObject({ code: "invalid" });

    fetchMock.mockResolvedValueOnce(descriptorResponse(DESCRIPTOR_BYTES, {
      "content-length": "9".repeat(400),
    }));
    await expect(load()).rejects.toMatchObject({ code: "invalid" });

    fetchMock.mockResolvedValueOnce(response(DESCRIPTOR_BYTES.slice(0, 10)));
    await expect(load()).rejects.toMatchObject({ code: "invalid" });
  });

  it("rejects an overflowing stream, cancels the reader and keeps the buffer bounded", async () => {
    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(response(streamed(
      [new Uint8Array(DESCRIPTOR_BYTES.byteLength + 1)],
      { cancel, open: true },
    )));
    await expect(load()).rejects.toMatchObject({ code: "invalid" });
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects a null body and a stream that ends short", async () => {
    fetchMock.mockResolvedValueOnce(response(null));
    await expect(load()).rejects.toMatchObject({ code: "invalid" });

    fetchMock.mockResolvedValueOnce(response(streamed([DESCRIPTOR_BYTES.slice(0, 4)])));
    await expect(load()).rejects.toMatchObject({ code: "invalid" });
  });

  it("rejects bytes that do not hash to the hint digest", async () => {
    const other = encoder.encode(JSON.stringify({ ...descriptorValue, css: "" }));
    fetchMock.mockResolvedValueOnce(descriptorResponse(other));
    await expect(load()).rejects.toMatchObject({ code: "invalid" });
  });

  it("rejects forged references and hints before any fetch", async () => {
    for (const hint of [
      { ...HINT, validatorVersion: "theme-assets-0" as typeof VALIDATOR_VERSION },
      { ...HINT, descriptorDigest: DESCRIPTOR_DIGEST.toUpperCase() },
      { ...HINT, descriptorDigest: "c".repeat(64), descriptorBytes: -1 },
      { ...HINT, descriptorBytes: 0 },
      { ...HINT, descriptorBytes: MAX_THEME_DESCRIPTOR_BYTES + 1 },
      { ...HINT, descriptorBytes: 1.5 },
    ]) {
      await expect(load(hint)).rejects.toMatchObject({ code: "invalid" });
    }
    for (const reference of [
      { ...REFERENCE, id: "../maze" },
      { ...REFERENCE, id: "Maze" },
      { ...REFERENCE, version: "1.2" },
      { ...REFERENCE, digest: "b".repeat(63) },
    ]) {
      await expect(loadRemoteThemeDescriptor(reference, HINT)).rejects.toMatchObject({ code: "invalid" });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("maps HTTP authorization and availability failures without reading the body", async () => {
    for (const status of [401, 403]) {
      const cancel = vi.fn();
      fetchMock.mockResolvedValueOnce(response(streamed([Uint8Array.of(1)], { cancel }), {}, status));
      await expect(load()).rejects.toMatchObject({ code: "authorization" });
      expect(cancel).toHaveBeenCalledOnce();
    }
    for (const status of [404, 429, 500]) {
      fetchMock.mockResolvedValueOnce(response(null, {}, status));
      await expect(load()).rejects.toMatchObject({ code: "unavailable" });
    }
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch https://example.test/?cookie=x"));
    const failure = await load().catch((error) => error);
    expect(failure).toBeInstanceOf(RemoteThemeResourceError);
    expect(failure).toMatchObject({ code: "unavailable" });
    expect(failure.message).not.toContain("example.test");
  });

  it("keeps aborts typed and cancels the reader before and after the response", async () => {
    const early = new AbortController();
    early.abort();
    await expect(load(HINT, early.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();

    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(response(streamed([DESCRIPTOR_BYTES.slice(0, 3)], { cancel, open: true })));
    const late = new AbortController();
    const pending = load(HINT, late.signal);
    await Promise.resolve();
    late.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalled();

    fetchMock.mockRejectedValueOnce(new DOMException("The operation was aborted.", "AbortError"));
    await expect(load()).rejects.toMatchObject({ name: "AbortError" });
  });
});

describe("remote theme asset loader", () => {
  it("rejects noncanonical keys and non-normalized MIME at construction", () => {
    for (const patch of [{ key: "a01" }, { key: "a16" }, { mime: "text/html" }]) {
      const descriptor = structuredClone(DESCRIPTOR);
      Object.assign(descriptor.assets[0], patch);
      expect(() => createRemoteThemeAssetLoader(REFERENCE, HINT, descriptor)).toThrow(RemoteThemeResourceError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("fetches only the descriptor's key with the pinned tuple", async () => {
    const loader = createRemoteThemeAssetLoader(REFERENCE, HINT, DESCRIPTOR);
    // Missing content-length is allowed; the read stays bounded by the descriptor's byte count.
    fetchMock.mockResolvedValueOnce(assetResponse(streamed([Uint8Array.from(IMAGE_BYTES)])));
    const controller = new AbortController();
    const bytes = await loader(DESCRIPTOR.assets[0], controller.signal);
    expect(bytes).toEqual(IMAGE_BYTES);
    expect(fetchMock.mock.calls[0][0]).toBe(ASSET_PATH);
    expect(fetchMock.mock.calls[0][1].signal).toBe(controller.signal);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refuses forged asset metadata before any fetch", async () => {
    const loader = createRemoteThemeAssetLoader(REFERENCE, HINT, DESCRIPTOR);
    const asset = DESCRIPTOR.assets[0];
    for (const forged of [
      { ...asset, key: "a1" },
      { ...asset, digest: "c".repeat(64) },
      { ...asset, mime: "image/gif" } as unknown as typeof asset,
      { ...asset, bytes: asset.bytes + 1 },
    ]) {
      await expect(loader(forged, new AbortController().signal)).rejects.toMatchObject({ code: "invalid" });
    }
    await expect(loader(null as never, new AbortController().signal)).rejects.toMatchObject({ code: "invalid" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a descriptor or hint that does not match the pinned reference", () => {
    expect(() => createRemoteThemeAssetLoader(
      { ...REFERENCE, digest: "c".repeat(64) }, HINT, DESCRIPTOR,
    )).toThrow(RemoteThemeResourceError);
    expect(() => createRemoteThemeAssetLoader(REFERENCE, { ...HINT, validatorVersion: "theme-assets-0" as typeof VALIDATOR_VERSION }, DESCRIPTOR))
      .toThrow(RemoteThemeResourceError);
    const forged = {
      ...DESCRIPTOR,
      reference: { ...REFERENCE, version: "9.9.9" },
    } as ValidatedThemeAssetDescriptor;
    expect(() => createRemoteThemeAssetLoader(REFERENCE, HINT, forged)).toThrow(RemoteThemeResourceError);
  });

  it("pins clones so later hint, reference or descriptor mutations do not widen the fetch", async () => {
    const reference = { ...REFERENCE };
    const hint = { ...HINT };
    const descriptor = structuredClone(DESCRIPTOR);
    const loader = createRemoteThemeAssetLoader(reference, hint, descriptor);
    reference.digest = "c".repeat(64);
    hint.descriptorDigest = "c".repeat(64);
    descriptor.assets[0].bytes = IMAGE_BYTES.byteLength + 100;
    fetchMock.mockResolvedValueOnce(assetResponse());
    await expect(loader(descriptor.assets[0], new AbortController().signal))
      .rejects.toMatchObject({ code: "invalid" });
    await expect(loader(DESCRIPTOR.assets[0], new AbortController().signal)).resolves.toEqual(IMAGE_BYTES);
    expect(fetchMock).toHaveBeenCalledWith(ASSET_PATH, expect.anything());
  });

  it("returns an owned copy even when the transport chunk is mutated later", async () => {
    const loader = createRemoteThemeAssetLoader(REFERENCE, HINT, DESCRIPTOR);
    const source = Uint8Array.from(IMAGE_BYTES);
    fetchMock.mockResolvedValueOnce(assetResponse(streamed([source])));
    const bytes = await loader(DESCRIPTOR.assets[0], new AbortController().signal);
    source.fill(0);
    expect(bytes).toEqual(IMAGE_BYTES);
  });

  it("rejects asset MIME, length and stream mismatches", async () => {
    const loader = createRemoteThemeAssetLoader(REFERENCE, HINT, DESCRIPTOR);
    for (const body of [
      assetResponse(IMAGE_BYTES, { "content-type": "font/otf" }),
      assetResponse(IMAGE_BYTES, { "content-length": String(IMAGE_BYTES.byteLength + 1) }),
      response(IMAGE_BYTES.slice(0, 2), { "content-type": "image/png" }),
      assetResponse(streamed([IMAGE_BYTES, Uint8Array.of(0)])),
      assetResponse(streamed([IMAGE_BYTES.slice(0, 3)])),
    ]) {
      fetchMock.mockResolvedValueOnce(body);
      await expect(loader(DESCRIPTOR.assets[0], new AbortController().signal))
        .rejects.toMatchObject({ code: "invalid" });
    }
  });

  it("does not fetch an asset before or after the caller's abort", async () => {
    const loader = createRemoteThemeAssetLoader(REFERENCE, HINT, DESCRIPTOR);
    const early = new AbortController();
    early.abort();
    await expect(loader(DESCRIPTOR.assets[0], early.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).not.toHaveBeenCalled();

    const cancel = vi.fn();
    fetchMock.mockResolvedValueOnce(assetResponse(streamed([IMAGE_BYTES.slice(0, 2)], { cancel, open: true })));
    const late = new AbortController();
    const pending = loader(DESCRIPTOR.assets[0], late.signal);
    await Promise.resolve();
    late.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalled();
  });

  it("never requests an arbitrary origin or encoded spelling", async () => {
    const loader = createRemoteThemeAssetLoader(REFERENCE, HINT, DESCRIPTOR);
    fetchMock.mockResolvedValueOnce(assetResponse());
    await loader(DESCRIPTOR.assets[0], new AbortController().signal);
    const path = fetchMock.mock.calls[0][0] as string;
    expect(path.startsWith("/api/v1/theme-resources/")).toBe(true);
    expect(path).not.toContain("%");
    expect(path).not.toContain("?");
    expect(path).toBe(ASSET_PATH);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: "same-origin", redirect: "error" });
  });
});
