import { createPortal } from "react-dom";
import { useEffect, useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import appCss from "../styles.css?inline";
import geistUrl from "../assets/Geist-Variable.ttf?url";
import chicagoUrl from "../assets/ChicagoFLF.woff2?url";
import type { Control, Theme } from "../lib/types";
import type { PluginSnapshots } from "../lib/plugin";
import { ControlTile } from "./ControlTile";
import { Dropdown } from "./Dropdown";

/**
 * EXPERIMENTAL, Storybook-only. Probes whether an isolated theme surface can hold real
 * React controls inside a script-disabled sandboxed frame. It is not public package
 * support, has no runtime enablement, and does not prove the native app's CSP.
 */

// Static document: no theme, package or user text is concatenated into this HTML.
const FRAME_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src blob: data:; font-src blob:; " +
  "connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";
const FRAME_DOCUMENT = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><meta name="color-scheme" content="dark"></head><body></body></html>`;

const CONTROLS: Control[] = [
  { id: "experiment-button", action: "obs-scene", label: "Camera", scene: "Camera" },
  { id: "experiment-slider", action: "volume", label: "Speakers", volume: 62 },
  { id: "experiment-dial", action: "volume", label: "Gain", volume: 38, presentation: "dial" },
  { id: "experiment-switch", action: "plugin", label: "Studio mute", pluginId: "surface", pluginAction: "mute", pluginArgs: { enabled: true }, presentation: "toggle-switch" },
  { id: "experiment-value", action: "plugin", label: "Input level", pluginId: "surface", pluginAction: "level", pluginArgs: { level: 62 }, presentation: "value" },
];

const plugins: PluginSnapshots = {
  surface: {
    status: "connected", lastError: null,
    state: {
      muted: true,
      levels: [{ value: 62, label: "Input", available: true, observation: { value: 62, unit: "%", observedAtMs: 1_700_000_000_000 } }],
    },
    manifest: {
      id: "surface", version: "1.0.0", protocolVersion: 1,
      actions: [
        { id: "mute", title: "Studio mute", config: { enabled: { type: "boolean", control: { stateKey: "muted" } } } },
        { id: "level", title: "Input level", config: { level: { type: "integer", minimum: 0, maximum: 100, choicesKey: "levels" } } },
      ],
      values: [{ id: "level", title: "Input level", config: { level: { type: "integer", minimum: 0, maximum: 100, choicesKey: "levels" } }, stateKey: "levels", entityKey: "level" }],
    },
  },
};

const THEMES: Theme[] = ["dark", "light", "glass", "terminal", "macintosh", "subway"];
const TILE_RADIUS: Record<Theme, string> = { dark: "7px", light: "7px", glass: "30px", terminal: "2px", macintosh: "4px", subway: "0px" };
const FONT_FAMILY: Record<Theme, string> = {
  dark: "Geist", light: "Geist", glass: "system-ui", terminal: "monospace", macintosh: "ChicagoFLF", subway: "Segoe UI",
};

// Static hostile fixture strings. Trial input only; never parsed into HTML.
const HOSTILE_CSS = [
  `:root { --tile-radius: 0px !important; --bg: #ff0000 !important; font-family: "Comic Sans MS" !important; }`,
  `html, body { background: #ff0000 !important; }`,
  `* { outline: 5px solid red !important; animation: hostile-pulse 1s infinite !important; }`,
  `body::before { content: ""; position: fixed; inset: 0; z-index: 2147483647; background: rgba(255, 0, 0, .35); pointer-events: none; }`,
  `@font-face { font-family: "Geist"; src: url("https://example.invalid/hostile-geist.woff2") format("woff2"); }`,
  `@font-face { font-family: "ChicagoFLF"; src: url("https://example.invalid/hostile-chicago.woff2") format("woff2"); }`,
  `@keyframes hostile-pulse { from { opacity: 1 } to { opacity: .2 } }`,
  `@import url("https://example.invalid/hostile.css");`,
  `body { background-image: url("https://example.invalid/hostile-body.png") !important; }`,
  `.control-tile { background-image: url("https://example.invalid/hostile-tile.png") !important; }`,
];

function ThemeFrame({ theme, id, width, height, hostile = false, children }: {
  theme: Theme; id: string; width: number; height: number; hostile?: boolean; children: React.ReactNode;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [doc, setDoc] = useState<Document | null>(null);
  const [sheet, setSheet] = useState<string | null>(null);
  const [fontError, setFontError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const blobs: string[] = [];
    // Fonts are fetched by the trusted host so the frame needs only blob:/data:.
    Promise.all([geistUrl, chicagoUrl].map(async url => {
      const response = await fetch(url);
      if (!response.ok) throw new Error("Bundled font unavailable");
      return response.blob();
    }))
      .then(fonts => {
        if (cancelled) return;
        const [geistBlob, chicagoBlob] = fonts.map(font => {
          const url = URL.createObjectURL(font);
          blobs.push(url);
          return url;
        });
        setSheet(appCss
          .replace(/url\([^)]*Geist-Variable[^)]*\)/g, `url("${geistBlob}")`)
          .replace(/url\([^)]*ChicagoFLF[^)]*\)/g, `url("${chicagoBlob}")`));
      })
      .catch(() => { if (!cancelled) setFontError(true); });
    return () => {
      cancelled = true;
      blobs.forEach(URL.revokeObjectURL);
    };
  }, []);

  useEffect(() => {
    const win = doc?.defaultView;
    if (!win || !frame.current) return;
    const target = frame.current;
    const violation = (event: SecurityPolicyViolationEvent) => {
      const blocked = new Set((target.dataset.cspBlocked ?? "").split(" ").filter(Boolean));
      if (event.blockedURI) blocked.add(event.blockedURI);
      target.dataset.cspBlocked = [...blocked].join(" ");
      target.dataset.cspViolations = String(Number(target.dataset.cspViolations ?? 0) + 1);
    };
    win.addEventListener("securitypolicyviolation", violation);
    return () => win.removeEventListener("securitypolicyviolation", violation);
  }, [doc]);

  useEffect(() => {
    if (!doc || sheet == null) return;
    doc.documentElement.dataset.theme = theme;
    doc.documentElement.dataset.appearance = theme;
    const trusted = doc.createElement("style");
    trusted.dataset.surfaceStyles = "trusted";
    trusted.textContent = sheet;
    doc.head.append(trusted);
    const hostileNodes = hostile ? HOSTILE_CSS.map(css => {
      const style = doc.createElement("style");
      style.dataset.surfaceStyles = "hostile";
      style.textContent = css;
      doc.head.append(style);
      return style;
    }) : [];
    return () => { trusted.remove(); hostileNodes.forEach(node => node.remove()); };
  }, [doc, sheet, theme, hostile]);

  return <>
    {fontError ? <p role="alert">Experimental surface fonts could not be loaded.</p> : null}
    <iframe
      ref={frame} id={id} data-testid={id} title={`Experimental theme surface (${theme})`}
      sandbox="allow-same-origin" srcDoc={FRAME_DOCUMENT}
      style={{ display: "block", width, height, border: "1px solid #555", borderRadius: 8, background: "#111" }}
      onLoad={(event) => {
        const loaded = event.currentTarget.contentDocument;
        if (loaded) setDoc(loaded);
      }}
    />
    {doc ? createPortal(
      <div style={{ minHeight: "100%", padding: 16, background: "var(--bg)", backgroundImage: "var(--app-bg-image)", color: "var(--text)" }}>
        {children}
      </div>,
      doc.body,
    ) : null}
  </>;
}

function SurfaceSet({ themes, width, height, hostile = false, withDropdown = false, reorder = false }: {
  themes: Theme[]; width: number; height: number; hostile?: boolean; withDropdown?: boolean; reorder?: boolean;
}) {
  const [events, setEvents] = useState<string[]>([]);
  const log = (entry: string) => setEvents(previous => [...previous, entry]);
  return <>
    {themes.map(theme => (
      <ThemeFrame key={theme} id={`theme-frame-${theme}`} theme={theme} width={width} height={height} hostile={hostile}>
        <section className="phone-section" data-theme={theme} data-appearance={theme}>
          <h2 className="section-heading">Experimental theme surface</h2>
          <div className={reorder ? "control-grid" : "phone-grid"}>
            {CONTROLS.map((control, index) => (
              <ControlTile key={control.id} control={control} plugins={plugins} variant={reorder ? "editor" : "phone"} appearance={theme} volume={62}
                order={reorder ? { index, total: CONTROLS.length, move: (id, target) => log(`move:${id}:${target}`) } : undefined}
                onPrimary={() => log(`primary:${theme}:${control.id}`)}
                onVolumeChange={(value) => log(`change:${theme}:${control.id}:${value}`)}
                onVolumeCommit={(value) => log(`commit:${theme}:${control.id}:${value}`)} />
            ))}
          </div>
          {withDropdown ? (
            <div style={{ marginTop: 12 }}>
              <button type="button" style={{ marginBottom: 12 }} data-testid={`outside-${theme}`} onClick={() => log(`outside:${theme}`)}>Outside</button>
              <Dropdown label="Output" value="alpha" options={[{ value: "alpha", label: "Alpha" }, { value: "bravo", label: "Bravo" }, { value: "charlie", label: "Charlie" }]}
                onChange={(value) => log(`dropdown:${theme}:${value}`)} />
            </div>
          ) : null}
        </section>
      </ThemeFrame>
    ))}
    <output data-testid="events" style={{ display: "block", marginTop: 8, fontFamily: "monospace", whiteSpace: "pre-wrap" }}>{events.join("\n")}</output>
  </>;
}

function frameFor(canvasElement: HTMLElement, theme: Theme) {
  const iframe = canvasElement.querySelector<HTMLIFrameElement>(`[data-testid="theme-frame-${theme}"]`);
  if (!iframe) throw new Error(`missing frame ${theme}`);
  return iframe;
}

async function frameBody(canvasElement: HTMLElement, theme: Theme) {
  const iframe = frameFor(canvasElement, theme);
  await waitFor(() => expect(iframe.contentDocument?.querySelector(".control-tile")).toBeTruthy());
  await waitFor(() => expect(iframe.contentDocument?.querySelector('style[data-surface-styles="trusted"]')).toBeTruthy());
  const doc = iframe.contentDocument!;
  await doc.fonts.ready;
  return { iframe, doc, ui: within(doc.body) };
}

const meta = {
  title: "Themes/Experimental isolated surface",
  parameters: { layout: "fullscreen", docs: { description: { component: "Experimental Storybook-only feasibility probe; not public package support." } } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const BuiltInAppearances: Story = {
  render: () => <div style={{ display: "flex", flexWrap: "wrap", gap: 16 }}>
    <SurfaceSet themes={THEMES} width={390} height={760} />
  </div>,
  play: async ({ canvasElement }) => {
    for (const theme of THEMES) {
      const { iframe, doc } = await frameBody(canvasElement, theme);
      expect(iframe.getAttribute("sandbox")).toBe("allow-same-origin");
      expect(doc.querySelector('script')).toBeNull();
      expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content")).toBe(FRAME_CSP);
      const tiles = Array.from(doc.querySelectorAll<HTMLElement>(".control-tile"));
      expect(tiles).toHaveLength(5);
      // Real component output: button, range, dial, switch and read-only value.
      expect(doc.querySelector(".control-tile[data-action='obs-scene'] .tile-primary")).toBeTruthy();
      expect(doc.querySelector(".control-tile input[type='range']:not([hidden])")).toBeTruthy();
      expect(doc.querySelector(".control-tile .dial-face[role='slider']")).toBeTruthy();
      expect(doc.querySelector(".control-tile [role='switch']")).toBeTruthy();
      expect(doc.querySelector(".control-tile .tile-reading output")).toBeTruthy();
      // Token, font and radius geometry match the built-in appearance.
      expect(getComputedStyle(tiles[0]).borderTopLeftRadius).toBe(TILE_RADIUS[theme]);
      expect(getComputedStyle(doc.body).fontFamily).toContain(FONT_FAMILY[theme]);
      if (theme === "dark") {
        await doc.fonts.load("13px Geist");
        expect(doc.fonts.check("13px Geist")).toBe(true);
      }
      if (theme === "macintosh") {
        await doc.fonts.load("13px ChicagoFLF");
        expect(doc.fonts.check("13px ChicagoFLF")).toBe(true);
      }
    }
    canvasElement.dataset.themeExperimentReady = "true";
  },
};

export const DesktopWidth: Story = {
  render: () => <SurfaceSet themes={["dark"]} width={900} height={560} />,
  play: async ({ canvasElement }) => {
    const { iframe, doc } = await frameBody(canvasElement, "dark");
    expect(iframe.getAttribute("sandbox")).toBe("allow-same-origin");
    const grid = doc.querySelector<HTMLElement>(".phone-grid")!;
    expect(getComputedStyle(grid).gridTemplateColumns.split(" ").length).toBe(4);
    const button = doc.querySelector<HTMLElement>(".control-tile[data-action='obs-scene']")!;
    const bounds = button.getBoundingClientRect();
    expect(bounds.width).toBeGreaterThan(150);
    expect(getComputedStyle(button).borderTopLeftRadius).toBe(TILE_RADIUS.dark);
    canvasElement.dataset.themeExperimentReady = "true";
  },
};

export const ParentCallbacks: Story = {
  render: () => <SurfaceSet themes={["dark"]} width={390} height={760} />,
  play: async ({ canvasElement }) => {
    const { doc } = await frameBody(canvasElement, "dark");
    const events = within(canvasElement).getByTestId("events");
    const button = doc.querySelector<HTMLButtonElement>(".control-tile[data-action='obs-scene'] .tile-primary")!;
    await userEvent.click(button);
    await waitFor(() => expect(events.textContent).toContain("primary:dark:experiment-button"));
    await userEvent.type(button, "{Enter}");
    await waitFor(() => expect(events.textContent!.match(/primary:dark:experiment-button/g)!.length).toBeGreaterThanOrEqual(2));

    const slider = doc.querySelector<HTMLInputElement>(".control-tile[data-action='volume'] input[type='range']")!;
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    fireEvent.change(slider, { target: { value: "63" } });
    fireEvent.keyUp(slider, { key: "ArrowRight" });
    await waitFor(() => expect(events.textContent).toContain("commit:dark:experiment-slider:63"));

    const toggle = doc.querySelector<HTMLElement>(".control-tile [role='switch']")!;
    const before = toggle.getAttribute("aria-checked");
    await userEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).not.toBe(before));

    const dial = doc.querySelector<HTMLElement>(".dial-face")!;
    fireEvent.keyDown(dial, { key: "ArrowUp" });
    fireEvent.keyUp(dial, { key: "ArrowUp" });
    await waitFor(() => expect(events.textContent).toContain("commit:dark:experiment-dial:63"));
    // The frame has no script access; the controls above are the real host components.
    expect(doc.querySelector("script")).toBeNull();
    canvasElement.dataset.themeExperimentReady = "true";
  },
};

export const GlassVerticalSlider: Story = {
  render: () => <SurfaceSet themes={["glass"]} width={390} height={760} />,
  play: async ({ canvasElement }) => {
    const { doc } = await frameBody(canvasElement, "glass");
    const slider = doc.querySelector<HTMLInputElement>(".control-tile[data-action='volume'] input[type='range']")!;
    expect(slider.getAttribute("aria-orientation")).toBe("vertical");
    const valueTile = doc.querySelector<HTMLElement>(".control-tile[data-presentation='value']")!;
    expect(getComputedStyle(valueTile).borderTopLeftRadius).toBe("30px");
    canvasElement.dataset.themeExperimentReady = "true";
  },
};

export const DropdownInteraction: Story = {
  render: () => <SurfaceSet themes={["dark"]} width={390} height={760} withDropdown />,
  play: async ({ canvasElement }) => {
    const { doc } = await frameBody(canvasElement, "dark");
    const events = within(canvasElement).getByTestId("events");
    const trigger = doc.querySelector<HTMLButtonElement>(".dropdown-trigger")!;
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await waitFor(() => expect(doc.querySelector(".dropdown-menu")).toBeTruthy());
    await waitFor(() => expect(doc.activeElement?.getAttribute("role")).toBe("menuitemradio"));
    fireEvent.keyDown(doc.activeElement!, { key: "ArrowDown" });
    await waitFor(() => expect(doc.activeElement?.getAttribute("aria-label")).toBe("Bravo"));
    await userEvent.click(within(doc.body).getByRole("menuitemradio", { name: "Alpha" }));
    await waitFor(() => expect(events.textContent).toContain("dropdown:dark:alpha"));
    expect(doc.querySelector(".dropdown-menu")).toBeNull();

    // The owning document's outside-pointer listener closes the menu; blur is a fallback.
    await userEvent.click(trigger);
    await waitFor(() => expect(doc.querySelector(".dropdown-menu")).toBeTruthy());
    await userEvent.click(within(doc.body).getByTestId("outside-dark"));
    await waitFor(() => expect(doc.querySelector(".dropdown-menu")).toBeNull());

    // Escape closes from the trigger path.
    await userEvent.click(trigger);
    await waitFor(() => expect(doc.querySelector(".dropdown-menu")).toBeTruthy());
    await userEvent.type(trigger, "{Escape}");
    await waitFor(() => expect(doc.querySelector(".dropdown-menu")).toBeNull());
    canvasElement.dataset.themeExperimentReady = "true";
  },
};

export const TileReordering: Story = {
  render: () => <SurfaceSet themes={["dark"]} width={390} height={760} reorder />,
  play: async ({ canvasElement }) => {
    const { doc } = await frameBody(canvasElement, "dark");
    const first = doc.querySelector<HTMLElement>(".control-tile")!;
    fireEvent.keyDown(first, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(within(canvasElement).getByTestId("events").textContent).toContain("move:experiment-button:1"));
    canvasElement.dataset.themeExperimentReady = "true";
  },
};

export const HostileCssCannotEscape: Story = {
  render: () => <div>
    <div data-testid="trusted-host-sample" style={{ width: 240, padding: 16, borderRadius: 12, background: "#123456", color: "#fff", fontFamily: "Geist", position: "relative", zIndex: 1 }}>
      Trusted install sample
    </div>
    <div style={{ height: 8 }} />
    <SurfaceSet themes={["dark"]} width={390} height={760} hostile />
    <SurfaceSet themes={["macintosh"]} width={390} height={760} />
  </div>,
  play: async ({ canvasElement }) => {
    const { iframe, doc } = await frameBody(canvasElement, "dark");
    const host = within(canvasElement).getByTestId("trusted-host-sample");
    const hostStyle = getComputedStyle(host);
    expect(hostStyle.borderTopLeftRadius).toBe("12px");
    expect(hostStyle.backgroundColor).toBe("rgb(18, 52, 86)");
    expect(hostStyle.fontFamily).toContain("Geist");
    await canvasElement.ownerDocument.fonts.load("16px Geist");
    expect(Array.from(canvasElement.ownerDocument.fonts).some(font => font.family === "Geist" && font.status === "loaded")).toBe(true);
    const neighbor = await frameBody(canvasElement, "macintosh");
    await neighbor.doc.fonts.load("13px ChicagoFLF");
    expect(Array.from(neighbor.doc.fonts).some(font => font.family === "ChicagoFLF" && font.status === "loaded")).toBe(true);
    expect(hostStyle.outlineStyle).not.toBe("solid");
    const hostBox = host.getBoundingClientRect();
    const top = canvasElement.ownerDocument.elementFromPoint(hostBox.left + 10, hostBox.top + 10);
    expect(top === host || host.contains(top)).toBe(true);

    // Regression-check the browser's frame isolation; styling inside the frame is intentionally author-owned.
    expect(getComputedStyle(doc.documentElement).getPropertyValue("--tile-radius").trim()).toBe("0px");
    expect(getComputedStyle(doc.querySelector<HTMLElement>(".control-tile")!).outlineWidth).toBe("5px");

    // Remote font/image/@import attempts are blocked by the frame CSP.
    await waitFor(() => expect(iframe.dataset.cspBlocked).toContain("example.invalid"));
    expect(doc.querySelector("script")).toBeNull();

    // DOM-injected inline script stays blocked by CSP + no allow-scripts.
    const script = doc.createElement("script");
    script.textContent = "window.__themeSurfaceScriptRan = true";
    doc.body.append(script);
    await new Promise(resolve => setTimeout(resolve, 50));
    expect((iframe.contentWindow as unknown as { __themeSurfaceScriptRan?: boolean }).__themeSurfaceScriptRan).toBeUndefined();
    canvasElement.dataset.themeExperimentReady = "true";
  },
};
