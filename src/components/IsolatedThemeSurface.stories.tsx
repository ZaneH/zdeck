import { useEffect, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import appCss from "../styles.css?inline";
import { deckHistoryShortcut } from "../lib/deckHistory";
import { pageArrowDelta } from "../lib/sections";
import { registerThemeSurfaceKeyHandler } from "../lib/themeSurfaceEvents";
import type { Control } from "../lib/types";
import { validateThemePresentation } from "../lib/themePresentation";
import { ActionIcon } from "./ActionIcon";
import { ControlTile } from "./ControlTile";
import { Dropdown } from "./Dropdown";
import { IsolatedThemeSurface } from "./IsolatedThemeSurface";

// Duplicated on purpose: the frame document is a fixed literal, so the test pins it.
const EXPECTED_CSP =
  "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src blob:; font-src blob:; " +
  "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

const CONTROLS: Control[] = [
  { id: "surface-camera", action: "obs-scene", label: "Camera", scene: "Camera" },
  { id: "surface-volume", action: "volume", label: "Speakers", volume: 50 },
];

const HOSTILE_CSS = [
  `:root { --tile-radius: 0px !important; --bg: #ff0000 !important; font-family: "Comic Sans MS" !important; }`,
  `html, body { background: #ff0000 !important; }`,
  `* { outline: 5px solid red !important; animation: hostile-pulse 1s infinite !important; }`,
  `body::before { content: ""; position: fixed; inset: 0; z-index: 2147483647; background: rgba(255, 0, 0, .35); pointer-events: none; }`,
  `@font-face { font-family: "Geist"; src: url("https://example.invalid/hostile-geist.woff2") format("woff2"); }`,
  `@keyframes hostile-pulse { from { opacity: 1 } to { opacity: .2 } }`,
  `@import url("https://example.invalid/hostile.css");`,
  `body { background-image: url("https://example.invalid/hostile-body.png") !important; }`,
];

function SurfaceFixture({ log }: { log: (entry: string) => void }) {
  const [volume, setVolume] = useState(50);
  const [output, setOutput] = useState("alpha");
  return <>
    <ControlTile control={CONTROLS[0]} variant="phone" volume={volume} onPrimary={() => log("primary")} />
    <ControlTile control={CONTROLS[1]} variant="phone" volume={volume}
      onVolumeChange={setVolume} onVolumeCommit={value => log(`volume:${value}`)} />
    <div style={{ marginTop: 12 }}>
      <Dropdown label="Output" value={output} options={[
        { value: "alpha", label: "Alpha" }, { value: "bravo", label: "Bravo" }, { value: "charlie", label: "Charlie" },
      ]} onChange={value => { setOutput(value); log(`output:${value}`); }} />
    </div>
  </>;
}

function useLog() {
  const [events, setEvents] = useState<string[]>([]);
  return { events, log: (entry: string) => setEvents(previous => [...previous, entry]) };
}

function EventLog({ events }: { events: string[] }) {
  return <output data-testid="events" style={{ display: "block", marginTop: 8, fontFamily: "monospace", whiteSpace: "pre-wrap" }}>{events.join("\n")}</output>;
}

function frameFor(canvasElement: HTMLElement, title: string) {
  const iframe = canvasElement.querySelector<HTMLIFrameElement>(`iframe[title="${title}"]`);
  if (!iframe) throw new Error(`missing frame ${title}`);
  return iframe;
}

async function surfaceBody(canvasElement: HTMLElement, title: string) {
  const iframe = frameFor(canvasElement, title);
  await waitFor(() => expect(iframe.contentDocument?.querySelector("[data-isolated-surface-root]")).toBeTruthy());
  await waitFor(() => expect(iframe.getBoundingClientRect().height).toBeGreaterThan(0));
  const doc = iframe.contentDocument!;
  await doc.fonts.ready;
  return { iframe, doc, ui: within(doc.body) };
}

const meta = {
  title: "Themes/Isolated surface",
  parameters: {
    layout: "fullscreen",
    docs: { description: { component: "CSP-restricted sandboxed frame for trusted host-rendered controls. Callers supply prepared stylesheet text; no package import is enabled." } },
  },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const ControlTileAndDropdown: Story = {
  render: () => {
    const { events, log } = useLog();
    return <div style={{ maxWidth: 420 }}>
      <IsolatedThemeSurface title="Isolated control surface" stylesheets={[appCss]} style={{ borderRadius: 8 }}>
        <div className="phone-section"><SurfaceFixture log={log} /></div>
      </IsolatedThemeSurface>
      <EventLog events={events} />
    </div>;
  },
  play: async ({ canvasElement }) => {
    const { iframe, doc } = await surfaceBody(canvasElement, "Isolated control surface");
    expect(iframe.getAttribute("sandbox")).toBe("allow-same-origin allow-scripts");
    expect(doc.querySelector("script")).toBeNull();
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content")).toBe(EXPECTED_CSP);
    expect(getComputedStyle(doc.body).margin).toBe("0px");
    expect(getComputedStyle(doc.body).display).toBe("flow-root");
    // Only the caller-supplied stylesheet reaches the frame head; the parent stays clean.
    expect(doc.querySelectorAll("style[data-isolated-surface-styles]")).toHaveLength(1);
    expect(canvasElement.ownerDocument.querySelector("style[data-isolated-surface-styles]")).toBeNull();
    expect(doc.querySelector(".control-tile[data-action='obs-scene']")).toBeTruthy();
    expect(doc.querySelector(".control-tile input[type='range']")).toBeTruthy();
    expect(doc.querySelector(".dropdown-trigger")).toBeTruthy();

    const events = within(canvasElement).getByTestId("events");
    const primary = doc.querySelector<HTMLButtonElement>(".control-tile[data-action='obs-scene'] .tile-primary")!;
    primary.focus();
    expect(doc.activeElement).toBe(primary);
    await userEvent.type(primary, "{Enter}");
    await waitFor(() => expect(events.textContent).toContain("primary"));

    const slider = doc.querySelector<HTMLInputElement>(".control-tile[data-action='volume'] input[type='range']")!;
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.change(slider, { target: { value: "51" } });
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    await waitFor(() => expect(events.textContent).toContain("volume:51"));

    const trigger = doc.querySelector<HTMLButtonElement>(".dropdown-trigger")!;
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await waitFor(() => expect(doc.querySelector(".dropdown-menu")).toBeTruthy());
    await userEvent.click(within(doc.body).getByRole("menuitemradio", { name: "Bravo" }));
    await waitFor(() => expect(events.textContent).toContain("output:bravo"));
    expect(doc.querySelector(".dropdown-menu")).toBeNull();
    canvasElement.dataset.isolatedSurfaceReady = "true";
  },
};

export const AutoHeight: Story = {
  render: () => {
    const [expanded, setExpanded] = useState(false);
    const { events, log } = useLog();
    return <div style={{ maxWidth: 420 }}>
      <button type="button" data-testid="toggle-height" onClick={() => setExpanded(value => !value)}>{expanded ? "Shrink" : "Grow"}</button>
      <IsolatedThemeSurface title="Auto height surface" stylesheets={[appCss]}>
        <div className="phone-section">
          <SurfaceFixture log={log} />
          <div data-testid="extra" style={{ height: expanded ? 420 : 0, transition: "none" }} />
        </div>
      </IsolatedThemeSurface>
      <EventLog events={events} />
    </div>;
  },
  play: async ({ canvasElement }) => {
    const { iframe } = await surfaceBody(canvasElement, "Auto height surface");
    const canvas = within(canvasElement);
    const initial = iframe.getBoundingClientRect().height;
    await userEvent.click(canvas.getByTestId("toggle-height"));
    await waitFor(() => expect(iframe.getBoundingClientRect().height).toBeGreaterThan(initial + 300));
    const grown = iframe.getBoundingClientRect().height;
    await userEvent.click(canvas.getByTestId("toggle-height"));
    await waitFor(() => expect(iframe.getBoundingClientRect().height).toBeLessThan(grown - 300));
    await waitFor(() => expect(Math.abs(iframe.getBoundingClientRect().height - initial)).toBeLessThan(2));
    canvasElement.dataset.isolatedSurfaceReady = "true";
  },
};

export const OversizedContent: Story = {
  render: () => {
    const [large, setLarge] = useState(true);
    return <div>
      <button onClick={() => setLarge(false)}>Shrink oversized surface</button>
      <IsolatedThemeSurface title="Bounded surface" stylesheets={[]}>
        <div style={{ height: large ? 50_000 : 64 }}>Scrollable content</div>
      </IsolatedThemeSurface>
    </div>;
  },
  play: async ({ canvasElement }) => {
    const { iframe, doc } = await surfaceBody(canvasElement, "Bounded surface");
    await waitFor(() => expect(iframe.getBoundingClientRect().height).toBe(16_384));
    expect(doc.documentElement.scrollHeight).toBeGreaterThan(16_384);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Shrink oversized surface" }));
    await waitFor(() => expect(iframe.getBoundingClientRect().height).toBe(64));
  },
};

export const ViewportFeedback: Story = {
  render: () => {
    const [feedback, setFeedback] = useState(true);
    return <div>
      <button onClick={() => setFeedback(false)}>Remove viewport dependence</button>
      <IsolatedThemeSurface title="Viewport feedback surface"
        stylesheets={[".feedback { height: calc(1000px - 100vh); } .fixed { height: 80px; }"]}>
        <div className={feedback ? "feedback" : "fixed"} />
      </IsolatedThemeSurface>
    </div>;
  },
  play: async ({ canvasElement }) => {
    const iframe = frameFor(canvasElement, "Viewport feedback surface");
    await waitFor(() => expect(iframe.getAttribute("data-auto-size-limited")).toBe("true"));
    const height = iframe.getBoundingClientRect().height;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    expect(iframe.getBoundingClientRect().height).toBe(height);
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Remove viewport dependence" }));
    await waitFor(() => expect(iframe.getBoundingClientRect().height).toBe(80));
    expect(iframe.getAttribute("data-auto-size-limited")).toBeNull();
  },
};

const VERTICAL_PROFILE = validateThemePresentation({
  sliderAxis: "vertical",
  rules: [{ match: {}, defaultColumns: 1, defaultRows: 2, minColumns: 1, minRows: 1,
    maxColumns: 4, maxRows: 24, shape: "external-slider" }],
})!;
const VERTICAL_CSS = `${appCss}\n.control-tile { height: 260px; }
.tile-volume { flex-direction: column; min-height: 190px; }
.tile-volume input[aria-orientation="vertical"] { width: 36px; min-height: 150px; writing-mode: vertical-lr; direction: rtl; }`;

export const SuppliedVerticalProfile: Story = {
  render: () => {
    const [volume, setVolume] = useState(50);
    const { events, log } = useLog();
    return <div style={{ maxWidth: 390 }}>
      <IsolatedThemeSurface title="Supplied profile surface" stylesheets={[VERTICAL_CSS]}>
        <ControlTile control={CONTROLS[1]} appearance="dark" presentationProfile={VERTICAL_PROFILE}
          variant="phone" volume={volume} onPrimary={() => {}} onVolumeChange={setVolume}
          onVolumeCommit={value => log(`committed:${value}`)} />
      </IsolatedThemeSurface>
      <EventLog events={events} />
    </div>;
  },
  play: async ({ canvasElement }) => {
    const { doc } = await surfaceBody(canvasElement, "Supplied profile surface");
    const slider = doc.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(slider.getAttribute("aria-orientation")).toBe("vertical");
    expect(slider.closest(".control-tile")?.getAttribute("data-shape")).toBe("external-slider");
    const box = slider.getBoundingClientRect();
    expect(box.height).toBeGreaterThan(box.width * 2);
    canvasElement.dataset.isolatedSurfaceReady = "true";
  },
};

export const HostileStylesheetCannotReachParent: Story = {
  render: () => {
    const { events, log } = useLog();
    return <div>
      <div data-testid="trusted-host-sample" style={{ width: 240, padding: 16, borderRadius: 12, background: "#123456", color: "#fff", fontFamily: "Geist", position: "relative", zIndex: 1 }}>
        Trusted install sample
      </div>
      <div style={{ height: 8 }} />
      <IsolatedThemeSurface title="Hostile stylesheet surface" stylesheets={[appCss, ...HOSTILE_CSS]}>
        <div className="phone-section"><SurfaceFixture log={log} /></div>
      </IsolatedThemeSurface>
      <EventLog events={events} />
    </div>;
  },
  play: async ({ canvasElement }) => {
    const { iframe, doc } = await surfaceBody(canvasElement, "Hostile stylesheet surface");
    const host = within(canvasElement).getByTestId("trusted-host-sample");
    const hostStyle = getComputedStyle(host);
    expect(hostStyle.borderTopLeftRadius).toBe("12px");
    expect(hostStyle.backgroundColor).toBe("rgb(18, 52, 86)");
    expect(hostStyle.fontFamily).toContain("Geist");
    expect(hostStyle.outlineStyle).not.toBe("solid");
    const box = host.getBoundingClientRect();
    const top = canvasElement.ownerDocument.elementFromPoint(box.left + 10, box.top + 10);
    expect(top === host || host.contains(top)).toBe(true);

    // Styling inside the frame is caller-owned by design; containment is the browser boundary.
    expect(getComputedStyle(doc.documentElement).getPropertyValue("--tile-radius").trim()).toBe("0px");
    expect(getComputedStyle(doc.querySelector<HTMLElement>(".control-tile")!).outlineWidth).toBe("5px");
    expect(iframe.getAttribute("sandbox")).toBe("allow-same-origin allow-scripts");

    const violations: string[] = [];
    iframe.contentWindow!.addEventListener("securitypolicyviolation", event => violations.push(event.blockedURI));
    const image = doc.createElement("img");
    image.src = "https://example.invalid/hostile.png";
    doc.body.append(image);
    await waitFor(() => expect(violations.some(uri => uri.includes("example.invalid"))).toBe(true));
    // CSP blocks injected scripts while host-owned portal callbacks remain usable in WebKit.
    const script = doc.createElement("script");
    script.textContent = "window.__isolatedSurfaceScriptRan = true";
    doc.body.append(script);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect((iframe.contentWindow as unknown as { __isolatedSurfaceScriptRan?: boolean }).__isolatedSurfaceScriptRan).toBeUndefined();
    canvasElement.dataset.isolatedSurfaceReady = "true";
  },
};

const FIRST_CSS = `${appCss}\n:root { --isolated-test: first; }`;
const SECOND_CSS = `${appCss}\n:root { --isolated-test: second; }`;

export const RerenderAndRemountCleanup: Story = {
  render: () => {
    const [sheet, setSheet] = useState(FIRST_CSS);
    const [mounted, setMounted] = useState(true);
    const [tick, setTick] = useState(0);
    const { events, log } = useLog();
    return <div style={{ maxWidth: 420 }}>
      <button type="button" data-testid="swap-sheet" onClick={() => setSheet(value => value === FIRST_CSS ? SECOND_CSS : FIRST_CSS)}>Swap stylesheet</button>
      <button type="button" data-testid="rerender" onClick={() => setTick(value => value + 1)}>Rerender {tick}</button>
      <button type="button" data-testid="toggle-mount" onClick={() => setMounted(value => !value)}>{mounted ? "Unmount" : "Mount"}</button>
      {mounted ? <IsolatedThemeSurface title="Remount surface" stylesheets={[sheet]}>
        <div className="phone-section"><SurfaceFixture log={log} /></div>
      </IsolatedThemeSurface> : null}
      <EventLog events={events} />
    </div>;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const { doc } = await surfaceBody(canvasElement, "Remount surface");
    expect(doc.querySelectorAll("style[data-isolated-surface-styles]")).toHaveLength(1);
    expect(getComputedStyle(doc.documentElement).getPropertyValue("--isolated-test").trim()).toBe("first");

    const originalSheet = doc.querySelector("style[data-isolated-surface-styles]");
    await userEvent.click(canvas.getByTestId("rerender"));
    await waitFor(() => expect(doc.querySelectorAll("style[data-isolated-surface-styles]")).toHaveLength(1));
    expect(doc.querySelector("style[data-isolated-surface-styles]")).toBe(originalSheet);

    await userEvent.click(canvas.getByTestId("swap-sheet"));
    await waitFor(() => expect(getComputedStyle(doc.documentElement).getPropertyValue("--isolated-test").trim()).toBe("second"));
    expect(doc.querySelectorAll("style[data-isolated-surface-styles]")).toHaveLength(1);

    await userEvent.click(canvas.getByTestId("toggle-mount"));
    await waitFor(() => expect(canvasElement.querySelector('iframe[title="Remount surface"]')).toBeNull());
    // Unmount removes the portal nodes from the old document too.
    await waitFor(() => expect(doc.querySelector("[data-isolated-surface-root]")).toBeNull());
    expect(doc.querySelectorAll("style[data-isolated-surface-styles]")).toHaveLength(0);

    await userEvent.click(canvas.getByTestId("toggle-mount"));
    const remounted = await surfaceBody(canvasElement, "Remount surface");
    expect(remounted.doc).not.toBe(doc);
    expect(remounted.doc.querySelectorAll("style[data-isolated-surface-styles]")).toHaveLength(1);
    expect(getComputedStyle(remounted.doc.documentElement).getPropertyValue("--isolated-test").trim()).toBe("second");
    await userEvent.type(remounted.doc.querySelector<HTMLButtonElement>(".control-tile .tile-primary")!, "{Enter}");
    await waitFor(() => expect(canvas.getByTestId("events").textContent).toContain("primary"));
    canvasElement.dataset.isolatedSurfaceReady = "true";
  },
};

// Real 8x8 PNG data URLs: host-owned custom icons keep their existing bounded image contract.
const ICON_A = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGO4oxGFFTEMLQkAUUZXgddmnHIAAAAASUVORK5CYII=";
const ICON_B = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGPQmHYHK2IYWhIA4BFmgXS/rFQAAAAASUVORK5CYII=";
const CUSTOM_ICON_CONTROL: Control = { id: "surface-icon", action: "obs-scene", label: "Artwork", scene: "Camera", icon: { type: "image", src: ICON_A } };

export const HostCustomIconInsideFrame: Story = {
  render: () => <div style={{ maxWidth: 420 }}>
    <IsolatedThemeSurface title="Custom icon surface" stylesheets={[appCss]}>
      <ControlTile control={CUSTOM_ICON_CONTROL} variant="editor" volume={0} />
    </IsolatedThemeSurface>
    <div data-testid="host-icon"><ActionIcon kind="obs-scene" icon={{ type: "image", src: ICON_A }} /></div>
  </div>,
  play: async ({ canvasElement }) => {
    const { doc } = await surfaceBody(canvasElement, "Custom icon surface");
    const image = doc.querySelector<HTMLImageElement>(".tile-icon img")!;
    await waitFor(() => expect(image.naturalWidth).toBeGreaterThan(0));
    expect(image.getAttribute("src")!.startsWith("blob:")).toBe(true);
    // Outside the frame the existing data URL behavior is unchanged.
    const host = within(canvasElement).getByTestId("host-icon").querySelector("img")!;
    expect(host.getAttribute("src")).toBe(ICON_A);
    canvasElement.dataset.isolatedSurfaceReady = "true";
  },
};

export const HostCustomIconSourceChange: Story = {
  render: () => {
    const [source, setSource] = useState(ICON_A);
    const [mounted, setMounted] = useState(true);
    return <div style={{ maxWidth: 420 }}>
      <button type="button" data-testid="swap-icon" onClick={() => setSource(value => value === ICON_A ? ICON_B : ICON_A)}>Swap icon</button>
      <button type="button" data-testid="toggle-icon-mount" onClick={() => setMounted(value => !value)}>{mounted ? "Unmount" : "Mount"}</button>
      {mounted ? <IsolatedThemeSurface title="Custom icon lifecycle surface" stylesheets={[appCss]}>
        <ControlTile control={{ ...CUSTOM_ICON_CONTROL, icon: { type: "image", src: source } }} variant="editor" volume={0} />
      </IsolatedThemeSurface> : null}
    </div>;
  },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const { doc } = await surfaceBody(canvasElement, "Custom icon lifecycle surface");
    const image = doc.querySelector<HTMLImageElement>(".tile-icon img")!;
    await waitFor(() => expect(image.naturalWidth).toBeGreaterThan(0));
    const firstUrl = image.getAttribute("src")!;
    expect(firstUrl.startsWith("blob:")).toBe(true);

    const revoke = URL.revokeObjectURL.bind(URL);
    const revoked: string[] = [];
    URL.revokeObjectURL = (url: string) => { revoked.push(url); revoke(url); };
    try {
      await userEvent.click(canvas.getByTestId("swap-icon"));
      await waitFor(() => expect(revoked).toContain(firstUrl));
      // A changed source must never keep rendering the old Blob URL.
      await waitFor(() => {
        const next = doc.querySelector<HTMLImageElement>(".tile-icon img");
        expect(next?.getAttribute("src")).not.toBe(firstUrl);
        expect(next?.naturalWidth).toBeGreaterThan(0);
      });
      const secondUrl = doc.querySelector<HTMLImageElement>(".tile-icon img")!.getAttribute("src")!;
      expect(secondUrl.startsWith("blob:")).toBe(true);

      await userEvent.click(canvas.getByTestId("toggle-icon-mount"));
      await waitFor(() => expect(revoked).toContain(secondUrl));
    } finally {
      URL.revokeObjectURL = revoke;
    }
    canvasElement.dataset.isolatedSurfaceReady = "true";
  },
};

function KeyboardBridgeFixture() {
  const [events, setEvents] = useState<string[]>([]);
  const [output, setOutput] = useState("alpha");
  useEffect(() => registerThemeSurfaceKeyHandler(event => {
    const target = event.target as (HTMLElement & { bridgeMarker?: string }) | null;
    const name = target?.bridgeMarker ?? target?.tagName ?? "none";
    // The real app handlers read the frame's own target through the same guards.
    const shortcut = deckHistoryShortcut(event);
    const delta = pageArrowDelta(event);
    setEvents(list => [...list, `${event.key}:${name}:${shortcut ?? delta}`]);
    if (event.key === "F10") event.preventDefault();
  }), []);
  return <div style={{ maxWidth: 420 }}>
    <IsolatedThemeSurface title="Keyboard bridge surface" stylesheets={[appCss]}>
      <div className="phone-section">
        <button type="button" data-testid="bridge-button">Focusable</button>
        <input data-testid="bridge-input" type="text" aria-label="Bridge text" />
        <ControlTile control={CONTROLS[1]} variant="phone" volume={50} onVolumeChange={() => {}} />
        <Dropdown label="Bridge output" value={output} options={[
          { value: "alpha", label: "Alpha" }, { value: "bravo", label: "Bravo" },
        ]} onChange={setOutput} />
      </div>
    </IsolatedThemeSurface>
    <EventLog events={events} />
  </div>;
}

export const KeyboardBridge: Story = {
  render: () => <KeyboardBridgeFixture />,
  play: async ({ canvasElement }) => {
    const { doc } = await surfaceBody(canvasElement, "Keyboard bridge surface");
    const log = within(canvasElement).getByTestId("events");
    const mark = (element: Element, marker: string) => { (element as Element & { bridgeMarker?: string }).bridgeMarker = marker; };

    const button = doc.querySelector<HTMLButtonElement>('[data-testid="bridge-button"]')!;
    mark(button, "button");
    button.focus();
    fireEvent.keyDown(button, { key: "z", ctrlKey: true });
    await waitFor(() => expect(log.textContent).toContain("z:button:undo"));

    // The parent sees the frame's focused node, not a copied event.
    const input = doc.querySelector<HTMLInputElement>('[data-testid="bridge-input"]')!;
    mark(input, "input");
    input.focus();
    fireEvent.keyDown(input, { key: "z", ctrlKey: true });
    await waitFor(() => expect(log.textContent).toContain("z:input:0"));

    const slider = doc.querySelector<HTMLInputElement>(".control-tile input[type='range']")!;
    mark(slider, "range");
    slider.focus();
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    await waitFor(() => expect(log.textContent).toContain("ArrowRight:range:0"));

    // A React control claims ArrowDown on the closed menu trigger: nothing is forwarded.
    const trigger = doc.querySelector<HTMLButtonElement>(".dropdown-trigger")!;
    mark(trigger, "trigger");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await waitFor(() => expect(doc.querySelector(".dropdown-menu")).toBeTruthy());
    expect(log.textContent).not.toContain("ArrowDown:trigger");
    // An open menu in the frame also blocks forwarding.
    const beforeMenu = log.textContent;
    fireEvent.keyDown(doc.body, { key: "x" });
    expect(log.textContent).toBe(beforeMenu);
    await userEvent.click(trigger);
    await waitFor(() => expect(doc.querySelector(".dropdown-menu")).toBeNull());

    // A child-side capture handler can still claim a key before the host sees it.
    const claim = (event: KeyboardEvent) => { if (event.key === "F9") event.preventDefault(); };
    doc.addEventListener("keydown", claim, true);
    button.focus();
    fireEvent.keyDown(button, { key: "F9" });
    expect(log.textContent).not.toContain("F9");
    doc.removeEventListener("keydown", claim, true);

    // The host's preventDefault reaches the frame's original native key event.
    expect(fireEvent.keyDown(button, { key: "F10" })).toBe(false);
    await waitFor(() => expect(log.textContent).toContain("F10:button:0"));
    canvasElement.dataset.isolatedSurfaceReady = "true";
  },
};
