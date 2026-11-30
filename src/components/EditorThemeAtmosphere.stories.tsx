import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import { createDefaultDeck } from "../lib/deck";
import { resolveDeckTheme } from "../lib/customThemes";
import type { InstalledTheme, ResolvedTheme } from "../lib/customThemes";
import { terminalStyleTheme } from "../lib/builtinStyleThemes";
import { validateThemePackage } from "../lib/themePackage";
import { ControlTile } from "./ControlTile";
import { StyledControlSurface } from "./StyledControlSurface";

const deck = createDefaultDeck();
const terminal = resolveDeckTheme({ ...deck, theme: "terminal" }, []);
const imported = resolveDeckTheme({ ...deck, customTheme: terminalStyleTheme!.reference }, [terminalStyleTheme!]);

function DeckSection({ theme, id }: { theme: ResolvedTheme; id: string }) {
  return <section className="deck-section" data-testid={`${id}-section`}
    data-appearance={theme.appearance} data-custom-theme={theme.custom ? "true" : undefined} style={theme.style}>
    <h2 className="section-heading">{id} controls</h2>
    <StyledControlSurface theme={theme} title={`${id} controls`} accent={deck.accent}>
      <div className="control-grid"><ControlTile control={deck.pages[0].sections[0].controls[0]}
        variant="editor" volume={50} appearance={theme.appearance} presentationProfile={theme.surface?.presentation} /></div>
    </StyledControlSurface>
  </section>;
}

function Shell({ appearance, id, children }: { appearance: "dark" | "light"; id: string; children?: ReactNode }) {
  return <div className="app-shell" data-testid={id} data-theme={appearance} data-appearance={appearance} style={{ height: 500, backgroundColor: "var(--bg)", color: "var(--text)" }}>
    <header className="topbar"><span>Deck navigation</span><button className="button secondary">Stream</button></header>
    <main className="app-content" style={{ padding: 16 }}>
      <h2>Section header</h2><label>Control label <input value="Camera" readOnly /></label>
      {children}
    </main>
    <footer className="status-footer">Trusted execution status</footer>
  </div>;
}

const black = validateThemePackage({ ...sample, appearance: { ...sample.appearance,
  colors: Object.fromEntries(Object.keys(sample.appearance.colors).map(key => [key, "#000000"])) } })!;
const blackTheme: InstalledTheme = { package: black, source: JSON.stringify(black),
  reference: { id: black.id, version: black.version, digest: "b".repeat(64) } };
const hostile = resolveDeckTheme({ ...deck, customTheme: blackTheme.reference }, [blackTheme]);

function TrustedChromeExample() {
  const [settings, setSettings] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <div className="app-shell" data-testid="hostile-shell" data-theme="dark" data-appearance="dark">
    <header className="topbar">Ambient deck chrome</header>
    <main className={settings ? "settings-view" : "workspace"}>
      {settings ? <h2>Settings</h2> : <DeckSection theme={hostile} id="hostile" />}
      <p role="alert" className="storage-alert">Saving failed. Your previous deck is preserved.</p>
      <p className="theme-recovery">Exact theme unavailable. Reinstall it or choose a built-in.</p>
      <div className="workspace-feedback"><span role="status">Control was not sent.</span></div>
      <button onClick={() => setSettings(true)}>Show Settings</button>
    </main>
    <footer className="status-footer">Run controls on this computer
      <div className="footer-popup">Trusted menu</div>
    </footer>
    <dialog ref={dialog} className="dialog" aria-label="Trusted install review"><p>Nothing has been installed.</p>
      <button onClick={() => dialog.current?.close()}>Close review</button></dialog>
  </div>;
}

function PhoneSurface({ kind, appearance }: { kind: "phone" | "remote"; appearance: "dark" | "subway" }) {
  return <div className={kind === "phone" ? "phone-shell" : "remote-app"} data-testid={`${kind}-${appearance}`}
    data-appearance={appearance} style={{ height: 190, minHeight: 0 }}>
    <main className="phone-main">
      <div className="phone-page-heading"><h1>{kind === "phone" ? "Local preview" : "Remote deck"}</h1></div>
    </main>
  </div>;
}

function relativeLuminance(color: string): number {
  const [r, g, b] = color.match(/[\d.]+/g)!.map(Number);
  const channel = (value: number) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrast(a: string, b: string): number {
  const [lighter, darker] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

const meta = { title: "Themes/App chrome boundary", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const AppChromeAndDeckSections: Story = {
  render: () => <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
    <Shell appearance="dark" id="dark"><DeckSection theme={terminal} id="terminal" /></Shell>
    <Shell appearance="light" id="light"><DeckSection theme={imported} id="imported" /></Shell>
  </div>,
  play: async ({ canvasElement }) => {
    const shells = [["dark", "#18191b", "rgb(241, 242, 243)"],
      ["light", "#f4f5f6", "rgb(37, 40, 44)"]] as const;
    for (const [id, background, text] of shells) {
      const shell = within(canvasElement).getByTestId(id);
      expect(getComputedStyle(shell).getPropertyValue("--bg").trim()).toBe(background);
      expect(getComputedStyle(shell).color).toBe(text);
      for (const selector of [".topbar", ".app-content", "h2"]) {
        expect(getComputedStyle(shell.querySelector(selector)!).color).toBe(text);
      }
      const section = shell.querySelector<HTMLElement>(".deck-section")!;
      const sectionStyle = getComputedStyle(section);
      expect(sectionStyle.getPropertyValue("--bg").trim()).toBe("#0b0f08");
      expect(sectionStyle.getPropertyValue("--text").trim()).toBe("#dcf3c8");
      const frame = section.querySelector("iframe");
      if (frame) {
        await waitFor(() => expect(frame.contentDocument?.querySelector(".control-tile")).toBeTruthy());
        expect(frame.getAttribute("sandbox")).toBe("allow-same-origin allow-scripts");
      }
    }
  },
};

export const PhoneSurfaceTitlesInAppChrome: Story = {
  render: () => <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
    <Shell appearance="dark" id="dark-chrome">
      <PhoneSurface kind="phone" appearance="subway" />
      <PhoneSurface kind="remote" appearance="subway" />
    </Shell>
    <Shell appearance="light" id="light-chrome">
      <PhoneSurface kind="phone" appearance="dark" />
      <PhoneSurface kind="remote" appearance="dark" />
    </Shell>
  </div>,
  play: async ({ canvasElement }) => {
    const cases = [["dark-chrome", "subway", "rgb(26, 26, 26)"],
      ["light-chrome", "dark", "rgb(241, 242, 243)"]] as const;
    for (const [chromeId, appearance, text] of cases) {
      const chrome = within(canvasElement).getByTestId(chromeId);
      for (const kind of ["phone", "remote"] as const) {
        const surface = within(chrome).getByTestId(`${kind}-${appearance}`);
        const title = getComputedStyle(surface.querySelector<HTMLElement>(".phone-page-heading h1")!);
        // The surface's own appearance wins over the inherited app chrome, not only its tokens.
        expect(title.color).toBe(text);
        expect(contrast(title.color, getComputedStyle(surface).backgroundColor)).toBeGreaterThanOrEqual(4.5);
      }
    }
  },
};

export const TrustedChromeWithCustomSection: Story = {
  render: () => <TrustedChromeExample />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const shell = canvas.getByTestId("hostile-shell");
    await waitFor(() => expect(canvas.getByRole("dialog").hasAttribute("open")).toBe(true));
    const section = shell.querySelector<HTMLElement>(".deck-section")!;
    expect(getComputedStyle(section).getPropertyValue("--text").trim()).toBe("#000000");
    expect(getComputedStyle(section).getPropertyValue("--bg").trim()).toBe("#000000");
    for (const selector of ["dialog", "[role='alert']", ".theme-recovery", ".workspace-feedback", ".footer-popup"]) {
      const target = shell.querySelector(selector)!;
      const css = getComputedStyle(target);
      expect(css.getPropertyValue("--bg").trim(), selector).toBe("#18191b");
      expect(css.getPropertyValue("--text").trim(), selector).toBe("#f1f2f3");
      expect(css.getPropertyValue("--danger").trim(), selector).toBe("#efa7b0");
      expect(css.color, selector).not.toBe("rgb(0, 0, 0)");
    }
    expect(getComputedStyle(shell).getPropertyValue("--bg").trim()).toBe("#18191b");
    expect(getComputedStyle(shell.querySelector(".status-footer")!).getPropertyValue("--bg").trim()).toBe("#18191b");
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe("");
    expect(document.documentElement.dataset.customTheme).toBeUndefined();
    await userEvent.click(canvas.getByRole("button", { name: "Close review" }));
    await userEvent.click(canvas.getByRole("button", { name: "Show Settings" }));
    expect(shell.querySelector(".deck-section")).toBeNull();
    expect(shell.style.getPropertyValue("--bg")).toBe("");
    expect(getComputedStyle(shell).getPropertyValue("--bg").trim()).toBe("#18191b");
  },
};
