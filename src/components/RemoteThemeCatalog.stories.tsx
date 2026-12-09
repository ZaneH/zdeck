import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import { createDefaultDeck, setCustomTheme } from "../lib/deck";
import { resolveDeckTheme } from "../lib/customThemes";
import { VALIDATOR_VERSION } from "../lib/themeAssetDescriptor";
import type { ValidatedThemeAssetDescriptor } from "../lib/themeAssetDescriptor";
import { validateThemePackage } from "../lib/themePackage";
import type { CustomThemeReference } from "../lib/themePackage";
import { presentationProfiles, validateThemePresentation } from "../lib/themePresentation";
import { useRemoteThemeCatalog } from "../lib/useRemoteThemeCatalog";
import type { PreparedThemeHint } from "../lib/themeResourceHint";
import { ACCENTS } from "../lib/types";
import { StyledControlSurface } from "./StyledControlSurface";

const pkg = validateThemePackage(sample)!;
const reference: CustomThemeReference = { id: pkg.id, version: pkg.version, digest: "a".repeat(64) };
const deck = setCustomTheme(createDefaultDeck(), reference, "dark");

const PNG_BASE64 = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4oxGFFTEMLQkAUUZXgddmnHIAAAAASUVORK5CYII=";
const PNG_DIGEST = "23672b2af590b21ce6da2a74cb2e70868efc5dcf3ec402a5d15500ec25e53e61";
const PNG_PLACEHOLDER = "aBcD01";
const pngBytes = () => Uint8Array.from(atob(PNG_BASE64), (char) => char.charCodeAt(0));

const CSS_A = '.remote-story { color: #f1f4ff; background: #10182c url("aBcD01"); background-size: cover; min-height: 120px; }';
const CSS_B = '.remote-story { color: #f1f4ff; background: #1a2c10 url("aBcD01"); background-size: cover; min-height: 120px; }';

function descriptor(css: string): ValidatedThemeAssetDescriptor {
  return {
    schema: 1,
    reference: { ...reference },
    validatorVersion: VALIDATOR_VERSION,
    package: pkg,
    presentation: validateThemePresentation(structuredClone(presentationProfiles.glass))!,
    css,
    urls: [{ placeholder: PNG_PLACEHOLDER, assetKey: "a0" }],
    assets: [{
      key: "a0", kind: "image", mime: "image/png", digest: PNG_DIGEST,
      bytes: 74, width: 8, height: 8, license: "MIT",
    }],
    licenseText: "MIT\n",
  };
}

const bytesA = new TextEncoder().encode(JSON.stringify(descriptor(CSS_A)));
const bytesB = new TextEncoder().encode(JSON.stringify(descriptor(CSS_B)));
const hintA: PreparedThemeHint = {
  reference: { ...reference },
  descriptorHint: { validatorVersion: VALIDATOR_VERSION, descriptorDigest: "", descriptorBytes: bytesA.byteLength },
};
const hintB: PreparedThemeHint = {
  reference: { ...reference },
  descriptorHint: { validatorVersion: VALIDATOR_VERSION, descriptorDigest: "", descriptorBytes: bytesB.byteLength },
};
// Valid shape, but the server bytes never match this digest: a genuine, visible failure.
const hintBroken: PreparedThemeHint = {
  reference: { ...reference },
  descriptorHint: { ...hintA.descriptorHint, descriptorDigest: "f".repeat(64) },
};

const realFetch = globalThis.fetch;
const gate = { promise: Promise.resolve(), resolve: () => {} };
type TransportMode = "ok" | "gate-a" | "deny" | "fail-once" | "fail-then-gate";

const transport = {
  mode: "ok" as TransportMode,
  descriptorCalls: [] as string[],
  assetCalls: [] as string[],
};

function resetTransport(mode: TransportMode) {
  transport.mode = mode;
  transport.descriptorCalls = [];
  transport.assetCalls = [];
  let release = () => {};
  gate.promise = new Promise<void>((resolve) => { release = resolve; });
  gate.resolve = release;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("/api/v1/theme-resources/")) return realFetch(input, init);
    if (url.includes("/assets/a0")) {
      transport.assetCalls.push(url);
      return new Response(pngBytes() as unknown as BodyInit, {
        status: 200, headers: { "content-type": "image/png" },
      });
    }
    if (url.endsWith("/descriptor")) {
      if (url.includes(hintA.descriptorHint.descriptorDigest)
        || url.includes(hintBroken.descriptorHint.descriptorDigest)) {
        transport.descriptorCalls.push(url);
        if (transport.mode === "gate-a" && url.includes(hintA.descriptorHint.descriptorDigest)) {
          await gate.promise;
        }
        if (transport.mode === "deny") return new Response(null, { status: 403 });
        if (transport.mode === "fail-once" && transport.descriptorCalls.length === 1) {
          return new Response(null, { status: 503 });
        }
        if (transport.mode === "fail-then-gate") {
          if (transport.descriptorCalls.length === 1) return new Response(null, { status: 503 });
          await gate.promise;
        }
        return new Response(bytesA as unknown as BodyInit, {
          status: 200, headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      if (url.includes(hintB.descriptorHint.descriptorDigest)) {
        transport.descriptorCalls.push(url);
        return new Response(bytesB as unknown as BodyInit, {
          status: 200, headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
}

const hintFor = (value: "a" | "b" | "broken"): PreparedThemeHint =>
  value === "a" ? { ...hintA, reference: { ...reference }, descriptorHint: { ...hintA.descriptorHint } }
    : value === "b" ? { ...hintB, reference: { ...reference }, descriptorHint: { ...hintB.descriptorHint } }
      : { ...hintBroken, reference: { ...reference }, descriptorHint: { ...hintBroken.descriptorHint } };

function Harness() {
  const [enabled, setEnabled] = useState(true);
  const [hint, setHint] = useState<"a" | "b" | "broken">("a");
  const [authority, setAuthority] = useState("phone");
  const [tick, setTick] = useState(0);
  const [count, setCount] = useState(0);
  const catalog = useRemoteThemeCatalog([], [hintFor(hint)], enabled, authority);
  const resolved = resolveDeckTheme(deck, catalog.themes);
  const rowState = catalog.rows.map((row) => row.status).join(",");
  return <div style={{ padding: 16, width: 420, maxWidth: "100%" }}>
    <output data-testid="row-state">{rowState}</output>
    <output data-testid="tick">{tick}</output>
    <output data-testid="enabled">{enabled ? "true" : "false"}</output>
    {catalog.error ? <p className="remote-warning" data-kind="theme">
      <span data-testid="catalog-error" role="alert">{catalog.error}</span>
      <button type="button" data-testid="retry-theme" className="button secondary small"
        disabled={catalog.pending} onClick={catalog.retry}>Retry theme resources</button>
    </p> : null}
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, margin: "8px 0" }}>
      <button type="button" data-testid="same-snapshot" onClick={() => setTick((value) => value + 1)}>Same snapshot</button>
      <button type="button" data-testid="change-hint" onClick={() => setHint("b")}>Change hint</button>
      <button type="button" data-testid="break-hint" onClick={() => setHint("broken")}>Break hint</button>
      <button type="button" data-testid="disable" onClick={() => setEnabled(false)}>Disable</button>
      <button type="button" data-testid="enable" onClick={() => setEnabled(true)}>Enable</button>
      <button type="button" data-testid="new-authority" onClick={() => setAuthority("phone-2")}>New authority</button>
      <button type="button" data-testid="retry-twice" onClick={() => {
        catalog.retry();
        catalog.retry();
      }}>Retry twice</button>
      <button type="button" data-testid="increment" onClick={() => setCount((value) => value + 1)}>Count {count}</button>
    </div>
    <StyledControlSurface theme={resolved} title="Remote story surface" accent={ACCENTS[0].value}>
      <section className="remote-story" data-testid="remote-surface">
        <h2>Remote theme</h2>
        <p>Trusted phone controls stay here while the descriptor is pending.</p>
      </section>
    </StyledControlSurface>
  </div>;
}

const meta = {
  title: "Phone/Remote theme catalog",
  component: Harness,
  parameters: { layout: "padded" },
  beforeEach: async ({ parameters }) => {
    // Hash the actual fixture bytes so package/profile edits cannot stale the valid hints.
    for (const [hint, bytes] of [[hintA, bytesA], [hintB, bytesB]] as const) {
      const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      hint.descriptorHint.descriptorDigest = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
    }
    resetTransport((parameters.transportMode as TransportMode) ?? "ok");
    return () => { globalThis.fetch = realFetch; };
  },
} satisfies Meta<typeof Harness>;
export default meta;
type Story = StoryObj<typeof meta>;

const stylesOf = (doc: Document) =>
  Array.from(doc.querySelectorAll("style[data-isolated-surface-styles]"))
    .map((node) => node.textContent ?? "").join("\n");

const firstBlobUrl = (doc: Document) => /url\("(blob:[^"]+)"\)/.exec(stylesOf(doc))?.[1] ?? "";
const surfaceIframe = (element: HTMLElement) =>
  element.querySelector<HTMLIFrameElement>('iframe[title="Remote story surface"]');

async function urlRevoked(url: string) {
  try { await realFetch(url); return false; } catch { return true; }
}

export const ReadyThenSameSnapshot: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(transport.descriptorCalls).toHaveLength(1));
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = surfaceIframe(canvasElement);
      expect(iframe?.contentDocument?.querySelector("[data-testid='remote-surface']")).toBeTruthy();
    });
    await waitFor(() => expect(stylesOf(iframe!.contentDocument!)).toContain('url("blob:'));
    expect(stylesOf(iframe!.contentDocument!)).toContain("#10182c");
    expect(stylesOf(iframe!.contentDocument!)).not.toContain(PNG_PLACEHOLDER);
    expect(canvas.getByTestId("row-state").textContent).toBe("ready");

    for (let index = 0; index < 3; index += 1) await userEvent.click(canvas.getByTestId("same-snapshot"));
    await waitFor(() => expect(canvas.getByTestId("tick").textContent).toBe("3"));
    expect(transport.descriptorCalls).toHaveLength(1);
    expect(surfaceIframe(canvasElement)).toBe(iframe);
  },
};

export const PendingKeepsTrustedControls: Story = {
  parameters: { transportMode: "gate-a" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(transport.descriptorCalls).toHaveLength(1));
    expect(surfaceIframe(canvasElement)).toBeNull();
    expect(canvas.getByTestId("remote-surface").textContent).toContain("Trusted phone controls");
    expect(canvas.getByTestId("row-state").textContent).toBe("pending");
    await userEvent.click(canvas.getByTestId("increment"));
    expect(canvas.getByTestId("increment").textContent).toBe("Count 1");

    gate.resolve();
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = surfaceIframe(canvasElement);
      expect(iframe?.contentDocument?.querySelector("[data-testid='remote-surface']")).toBeTruthy();
    });
    await waitFor(() => expect(canvas.getByTestId("row-state").textContent).toBe("ready"));
    expect(stylesOf(iframe!.contentDocument!)).toContain("#10182c");
  },
};

export const ChangedHintAbortsAndLateBytesAreIgnored: Story = {
  parameters: { transportMode: "gate-a" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(transport.descriptorCalls).toHaveLength(1));
    await userEvent.click(canvas.getByTestId("change-hint"));
    await waitFor(() => expect(transport.descriptorCalls).toHaveLength(2));
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = surfaceIframe(canvasElement);
      expect(iframe?.contentDocument?.querySelector("[data-testid='remote-surface']")).toBeTruthy();
    });
    await waitFor(() => expect(stylesOf(iframe!.contentDocument!)).toContain("#1a2c10"));
    expect(stylesOf(iframe!.contentDocument!)).not.toContain("#10182c");

    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(stylesOf(iframe!.contentDocument!)).toContain("#1a2c10");
    expect(stylesOf(iframe!.contentDocument!)).not.toContain("#10182c");
  },
};

export const DisableAndReenableUsesFreshAuthority: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(transport.descriptorCalls).toHaveLength(1));
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = surfaceIframe(canvasElement);
      expect(iframe?.contentDocument?.querySelector("[data-testid='remote-surface']")).toBeTruthy();
    });
    await waitFor(() => expect(stylesOf(iframe!.contentDocument!)).toContain('url("blob:'));
    const blobUrl = firstBlobUrl(iframe!.contentDocument!);
    expect(blobUrl).not.toBe("");

    await userEvent.click(canvas.getByTestId("disable"));
    await waitFor(() => expect(surfaceIframe(canvasElement)).toBeNull());
    expect(canvas.getByTestId("remote-surface").textContent).toContain("Trusted phone controls");
    await waitFor(async () => expect(await urlRevoked(blobUrl)).toBe(true));

    await userEvent.click(canvas.getByTestId("enable"));
    await waitFor(() => expect(transport.descriptorCalls).toHaveLength(2));
    await waitFor(() => expect(surfaceIframe(canvasElement)?.contentDocument
      ?.querySelector("[data-testid='remote-surface']")).toBeTruthy());

    await userEvent.click(canvas.getByTestId("new-authority"));
    await waitFor(() => expect(transport.descriptorCalls).toHaveLength(3));
  },
};

export const BrokenHintShowsVisibleTrustedAlert: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByTestId("break-hint"));
    await waitFor(() => expect(canvas.getByTestId("catalog-error").textContent)
      .toBe("The desktop sent an invalid theme resource."));
    expect(surfaceIframe(canvasElement)).toBeNull();
    expect(canvas.getByTestId("remote-surface").textContent).toContain("Trusted phone controls");
  },
};

export const FailedRequestRetriesWithoutNewAuthority: Story = {
  parameters: { transportMode: "fail-once" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByTestId("catalog-error").textContent)
      .toBe("Theme resources are not available from the desktop."));
    expect(canvas.getByTestId("row-state").textContent).toBe("unavailable");
    expect(surfaceIframe(canvasElement)).toBeNull();
    const retry = canvas.getByTestId("retry-theme");
    expect(retry).toBeEnabled();
    await userEvent.click(retry);
    await waitFor(() => expect(canvas.queryByTestId("catalog-error")).toBeNull());
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = surfaceIframe(canvasElement);
      expect(iframe?.contentDocument?.querySelector("[data-testid='remote-surface']")).toBeTruthy();
    });
    await waitFor(() => expect(canvas.getByTestId("row-state").textContent).toBe("ready"));
    expect(stylesOf(iframe!.contentDocument!)).toContain("#10182c");
    expect(canvas.getByTestId("enabled").textContent).toBe("true");
    expect(transport.descriptorCalls).toHaveLength(2);
  },
};

export const DeferredRetryIgnoresDoubleClick: Story = {
  parameters: { transportMode: "fail-then-gate" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByTestId("catalog-error")).toBeTruthy());
    expect(transport.descriptorCalls).toHaveLength(1);
    await userEvent.click(canvas.getByTestId("retry-twice"));
    await waitFor(() => expect(transport.descriptorCalls).toHaveLength(2));
    expect(canvas.queryByTestId("catalog-error")).toBeNull();
    gate.resolve();
    let iframe: HTMLIFrameElement | null = null;
    await waitFor(() => {
      iframe = surfaceIframe(canvasElement);
      expect(iframe?.contentDocument?.querySelector("[data-testid='remote-surface']")).toBeTruthy();
    });
    expect(transport.descriptorCalls).toHaveLength(2);
    expect(canvas.getByTestId("row-state").textContent).toBe("ready");
  },
};

export const DeniedDescriptorShowsTrustedAlert: Story = {
  parameters: { transportMode: "deny" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await waitFor(() => expect(canvas.getByTestId("catalog-error").textContent)
      .toBe("This device is not authorized to load theme resources."));
    expect(surfaceIframe(canvasElement)).toBeNull();
    expect(canvas.getByTestId("remote-surface").textContent).toContain("Trusted phone controls");
  },
};
