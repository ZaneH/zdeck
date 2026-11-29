import { useEffect, useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import { createDefaultDeck } from "../lib/deck";
import { applyTheme } from "../lib/theme";
import { editorThemeStyle, resolveDeckTheme } from "../lib/customThemes";
import type { InstalledTheme, ResolvedTheme } from "../lib/customThemes";
import { terminalStyleTheme } from "../lib/builtinStyleThemes";
import { validateThemePackage } from "../lib/themePackage";
import { ControlTile } from "./ControlTile";
import { StyledControlSurface } from "./StyledControlSurface";

const deck = createDefaultDeck();
const builtin = resolveDeckTheme({ ...deck, theme: "terminal" }, []);
const imported = resolveDeckTheme({ ...deck, customTheme: terminalStyleTheme!.reference }, [terminalStyleTheme!]);

function Shell({ theme, id }: { theme: ResolvedTheme; id: string }) {
  const style = editorThemeStyle(theme);
  return <div className="app-shell" data-testid={id} data-editor-palette={style ? "true" : undefined}
    data-trusted-theme={theme.appearance} style={{ ...style, height: 500 }}>
    <header className="topbar"><span>Deck navigation</span><button className="button secondary">Stream</button></header>
    <main className="app-content" style={{ padding: 16 }}>
      <h2>Section header</h2><label>Control label <input value="Camera" readOnly /></label>
      <StyledControlSurface theme={theme} title={`${id} controls`} accent={deck.accent}>
        <div className="control-grid"><ControlTile control={deck.pages[0].sections[0].controls[0]}
          variant="editor" volume={50} appearance={theme.appearance} presentationProfile={theme.surface?.presentation} /></div>
      </StyledControlSurface>
    </main>
    <footer className="status-footer">Trusted execution status</footer>
  </div>;
}

const black = validateThemePackage({ ...sample, appearance: { ...sample.appearance,
  colors: Object.fromEntries(Object.keys(sample.appearance.colors).map(key => [key, "#000000"])) } })!;
const blackTheme: InstalledTheme = { package: black, source: JSON.stringify(black),
  reference: { id: black.id, version: black.version, digest: "b".repeat(64) } };
const hostile = resolveDeckTheme({ ...deck, customTheme: blackTheme.reference }, [blackTheme]);

function TrustedSurfacesExample() {
  const [settings, setSettings] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { applyTheme("dark", deck.accent); dialog.current?.showModal(); }, []);
  const palette = settings ? null : editorThemeStyle(hostile);
  return <div className="app-shell" data-testid="hostile-shell" data-editor-palette={palette ? "true" : undefined}
    data-trusted-theme={palette ? hostile.appearance : undefined} style={palette ?? undefined}>
    <header className="topbar">Ambient deck chrome</header>
    <main className={settings ? "settings-view" : "workspace"}>
      <h2>{settings ? "Settings" : "Deck"}</h2>
      <p role="alert" className="storage-alert">Saving failed. Your previous deck is preserved.</p>
      <p className="theme-recovery">Exact theme unavailable. Reinstall it or choose a built-in.</p>
      <div className="workspace-feedback"><span role="status">Control was not sent.</span></div>
      <button onClick={() => setSettings(true)}>Show Settings</button>
    </main>
    <footer className="status-footer">Run controls on this computer
      <div className="footer-popup">Trusted menu</div>
    </footer>
    <dialog ref={dialog} aria-label="Trusted install review"><p>Nothing has been installed.</p>
      <button onClick={() => dialog.current?.close()}>Close review</button></dialog>
  </div>;
}

const meta = { title: "Themes/Editor atmosphere", parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const BuiltinAndImported: Story = {
  render: () => <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16 }}>
    <Shell theme={builtin} id="builtin" /><Shell theme={imported} id="imported" />
  </div>,
  play: async ({ canvasElement }) => {
    for (const id of ["builtin", "imported"]) {
      const shell = within(canvasElement).getByTestId(id);
      expect(getComputedStyle(shell).backgroundColor).toBe("rgb(11, 15, 8)");
      expect(getComputedStyle(shell).color).toBe("rgb(220, 243, 200)");
      for (const selector of [".topbar", ".app-content", "h2"]) {
        expect(getComputedStyle(shell.querySelector(selector)!).color).toBe("rgb(220, 243, 200)");
      }
      const frame = shell.querySelector("iframe")!;
      await waitFor(() => expect(frame.contentDocument?.querySelector(".control-tile")).toBeTruthy());
      expect(frame.getAttribute("sandbox")).toBe("allow-same-origin allow-scripts");
      const footer = getComputedStyle(shell.querySelector(".status-footer")!);
      expect(footer.getPropertyValue("--bg").trim()).toBe("#0b0f08");
      expect(footer.backgroundColor).toBe("rgb(16, 22, 13)");
      expect(footer.borderTopColor).toBe("rgb(46, 61, 37)");
    }
  },
};

export const TrustedSurfacesAndSettings: Story = {
  render: () => <TrustedSurfacesExample />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const shell = canvas.getByTestId("hostile-shell");
    await waitFor(() => expect(canvas.getByRole("dialog").hasAttribute("open")).toBe(true));
    expect(getComputedStyle(shell).getPropertyValue("--text").trim()).toBe("#000000");
    for (const selector of ["dialog", "[role='alert']", ".theme-recovery", ".workspace-feedback", ".footer-popup"]) {
      const target = shell.querySelector(selector)!;
      const css = getComputedStyle(target);
      expect(css.getPropertyValue("--bg").trim(), selector).toBe("#18191b");
      expect(css.getPropertyValue("--text").trim(), selector).toBe("#f1f2f3");
      expect(css.getPropertyValue("--danger").trim(), selector).toBe("#efa7b0");
      expect(css.backgroundColor, selector).not.toBe("rgba(0, 0, 0, 0)");
      expect(css.color, selector).not.toBe("rgb(0, 0, 0)");
    }
    // The routine footer now follows the validated palette; popups keep trusted readable tokens.
    expect(getComputedStyle(shell.querySelector(".status-footer")!).getPropertyValue("--bg").trim()).toBe("#000000");
    expect(document.documentElement.style.getPropertyValue("--bg")).toBe("");
    expect(document.documentElement.dataset.customTheme).toBeUndefined();
    await userEvent.click(canvas.getByRole("button", { name: "Close review" }));
    await userEvent.click(canvas.getByRole("button", { name: "Show Settings" }));
    expect(shell.dataset.editorPalette).toBeUndefined();
    expect(shell.style.getPropertyValue("--bg")).toBe("");
    expect(getComputedStyle(shell).getPropertyValue("--bg").trim()).toBe("#18191b");
  },
};
