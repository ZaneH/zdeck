import { useEffect, useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import { controlVolume } from "../lib/actions";
import { createDefaultDeck, pageControls } from "../lib/deck";
import { addSection, setSectionCustomTheme } from "../lib/sections";
import { validateThemePackage } from "../lib/themePackage";
import type { CustomThemeReference } from "../lib/themePackage";
import type { InstalledTheme } from "../lib/customThemes";
import type { Deck } from "../lib/types";
import { customThemeStyle, resolveSectionTheme } from "../lib/customThemes";
import { applyTheme } from "../lib/theme";
import { usePhoneViewportTheme } from "../lib/usePhoneViewportTheme";
import { ControlTile } from "./ControlTile";
import { PhoneDeck } from "./PhoneDeck";
import { SectionList } from "./SectionList";

const pkg = validateThemePackage(sample)!;
const reference: CustomThemeReference = { id: pkg.id, version: pkg.version, digest: "a".repeat(64) };
const installed: InstalledTheme = { package: pkg, reference, source: JSON.stringify(pkg) };
const FIRST = "page_stream_section";
const withSecond = addSection(createDefaultDeck(), "page_stream")!.deck;
const themed = setSectionCustomTheme(withSecond, FIRST, reference, pkg.appearance.base);

function SectionExample({ deck = themed }: { deck?: Deck }) {
  const page = deck.pages[0];
  return (
    <div style={{ width: 520, maxWidth: "100%" }}>
      <SectionList
        deck={deck} page={page} selectedSectionId={FIRST} themes={[installed]}
        onSelect={() => {}} onAdd={() => {}} onRename={() => {}} onDuplicate={() => {}}
        onRemove={() => {}} onMove={() => {}} onTheme={() => {}} onCustomTheme={() => {}} onAccent={() => {}}
        resolveTheme={(section) => resolveSectionTheme(deck, section, [installed])}
        renderControls={(section) => {
          const appearance = resolveSectionTheme(deck, section, [installed]).appearance;
          return <div className="control-grid">
            {section.controls.map((control) => <ControlTile key={control.id} control={control}
              variant="editor" appearance={appearance} volume={controlVolume(control)} />)}
          </div>;
        }}
      />
    </div>
  );
}

function TrustedChromeExample() {
  useEffect(() => { applyTheme("dark", "#4cc9f0"); }, []);
  return (
    <div className="app-shell" data-testid="editor-shell">
      <div className="settings-view" data-testid="trusted-settings" style={{ padding: 16 }}>
        <p className="field-note">Trusted settings copy</p>
        <button type="button" className="button secondary">Import theme file…</button>
        <div className="theme-preview" data-testid="install-preview"
          data-theme={pkg.appearance.base} data-appearance={pkg.appearance.base}
          data-custom-theme="true" data-custom-motif={pkg.appearance.motif}
          style={customThemeStyle(pkg) ?? undefined}>
          <p className="theme-preview-name">{pkg.name}</p>
        </div>
      </div>
      <SectionExample deck={{ ...themed, customTheme: reference, pages: themed.pages.map(page => ({
        ...page, sections: page.sections.map(section => section.id === FIRST ? section : { ...section, theme: "dark" }),
      })) }} />
    </div>
  );
}

function PhoneExample() {
  return <div style={{ width: 390, maxWidth: "100%" }}>
    <PhoneDeck initialDeck={themed} initialStatus="loaded" mode="native" installedThemes={[installed]} />
  </div>;
}

function PhoneViewportSurface({ custom }: { custom: boolean }) {
  const scrollerRef = useRef<HTMLElement>(null);
  const deck = custom ? themed : createDefaultDeck();
  const surface = resolveSectionTheme(deck, deck.pages[0].sections[0], [installed]);
  usePhoneViewportTheme(scrollerRef, surface);
  return <div className="remote-app" data-appearance={surface.appearance} style={surface.style}>
    <main className="phone-main" ref={scrollerRef}>Phone viewport</main>
  </div>;
}

function PhoneViewportExample() {
  const [mode, setMode] = useState<"custom" | "builtin" | "closed">("closed");
  return <>
    <button type="button" onClick={() => setMode("custom")}>Open phone</button>
    <button type="button" onClick={() => setMode("builtin")}>Built-in section</button>
    <button type="button" onClick={() => setMode("closed")}>Close phone</button>
    {mode !== "closed" ? <PhoneViewportSurface custom={mode === "custom"} /> : null}
  </>;
}

const meta = {
  title: "Settings/External theme rendering",
  component: SectionExample,
  parameters: { layout: "padded" },
} satisfies Meta<typeof SectionExample>;
export default meta;
type Story = StoryObj<typeof meta>;

export const Section: Story = {
  play: async ({ canvasElement }) => {
    const custom = canvasElement.querySelector<HTMLElement>('.deck-section[data-custom-theme="true"]')!;
    expect(custom.dataset.customMotif).toBe("maze");
    expect(custom.style.getPropertyValue("--bg")).toBe("#05060c");
    expect(custom.style.getPropertyValue("--tile-radius")).toBe("8px");
    expect(custom.querySelectorAll(".control-tile").length).toBeGreaterThan(0);
    const builtin = canvasElement.querySelector<HTMLElement>(".deck-section:not([data-custom-theme])")!;
    expect(builtin.dataset.customMotif).toBeUndefined();
    expect(builtin.style.getPropertyValue("--bg")).toBe("");
    expect(pageControls(themed.pages[0]).length).toBeGreaterThan(0);
  },
};

export const TrustedChrome: Story = {
  render: () => <TrustedChromeExample />,
  play: async ({ canvasElement }) => {
    const root = document.documentElement;
    expect(root.dataset.customTheme).toBeUndefined();
    expect(root.dataset.customMotif).toBeUndefined();
    expect(root.style.getPropertyValue("--bg")).toBe("");
    expect(root.style.getPropertyValue("--custom-motif-image")).toBe("");
    expect(getComputedStyle(root).getPropertyValue("--bg").trim()).toBe("#18191b");

    const shell = canvasElement.querySelector<HTMLElement>('[data-testid="editor-shell"]')!;
    expect(shell.style.getPropertyValue("--text")).toBe("");
    expect(shell.style.backgroundColor).toBe("");
    expect(getComputedStyle(shell).backgroundImage).toBe("none");
    const backdrop = canvasElement.querySelector<HTMLElement>(".deck-sections")!;
    expect(getComputedStyle(backdrop).backgroundColor).toBe("rgb(5, 6, 12)");
    expect(getComputedStyle(backdrop).backgroundImage).toContain("data:image/svg+xml");
    expect(backdrop.contains(canvasElement.querySelector('[data-testid="trusted-settings"]'))).toBe(false);

    const trusted = canvasElement.querySelector<HTMLElement>('[data-testid="trusted-settings"]')!;
    expect(getComputedStyle(trusted).getPropertyValue("--bg").trim()).toBe("#18191b");
    expect(getComputedStyle(trusted).getPropertyValue("--text").trim()).toBe("#f1f2f3");
    expect(getComputedStyle(trusted).getPropertyValue("--danger").trim()).toBe("#efa7b0");

    const preview = canvasElement.querySelector<HTMLElement>('[data-testid="install-preview"]')!;
    expect(getComputedStyle(preview).getPropertyValue("--bg").trim()).toBe("#05060c");
    expect(getComputedStyle(preview).getPropertyValue("--tile-radius").trim()).toBe("8px");

    const custom = canvasElement.querySelector<HTMLElement>('.deck-section[data-custom-theme="true"]')!;
    expect(getComputedStyle(custom).getPropertyValue("--bg").trim()).toBe("#05060c");
    expect(getComputedStyle(custom).backgroundImage).toContain("data:image/svg+xml");
    const builtin = canvasElement.querySelector<HTMLElement>(".deck-section:not([data-custom-theme])")!;
    expect(builtin.style.getPropertyValue("--bg")).toBe("");
    expect(getComputedStyle(builtin).getPropertyValue("--bg").trim()).toBe("#18191b");
  },
};

export const PhoneViewport: Story = {
  render: () => <PhoneViewportExample />,
  beforeEach: () => {
    const root = document.documentElement;
    const body = document.body;
    const rootColor = root.style.backgroundColor;
    const bodyColor = body.style.backgroundColor;
    const meta = document.createElement("meta");
    meta.name = "theme-color";
    meta.content = "#18191b";
    document.head.append(meta);
    return () => {
      root.style.backgroundColor = rootColor;
      body.style.backgroundColor = bodyColor;
      meta.remove();
    };
  },
  play: async ({ canvasElement }) => {
    const root = document.documentElement;
    const body = document.body;
    const meta = document.querySelector('meta[name="theme-color"]')!;
    const buttons = canvasElement.querySelectorAll<HTMLButtonElement>("button");
    buttons[0].click();
    await waitFor(() => expect(body.style.backgroundColor).toBe("rgb(5, 6, 12)"));
    expect(root.style.backgroundColor).toBe("rgb(5, 6, 12)");
    expect(meta.getAttribute("content")).toBe("rgb(5, 6, 12)");
    expect(root.style.getPropertyValue("--bg")).toBe("");
    buttons[1].click();
    await waitFor(() => expect(body.style.backgroundColor).toBe("rgb(24, 25, 27)"));
    expect(meta.getAttribute("content")).toBe("rgb(24, 25, 27)");
    buttons[2].click();
    await waitFor(() => expect(body.style.backgroundColor).toBe(""));
    expect(root.style.backgroundColor).toBe("");
    expect(meta.getAttribute("content")).toBe("#18191b");
  },
};

export const Phone: Story = {
  render: () => <PhoneExample />,
  play: async ({ canvasElement }) => {
    const shell = canvasElement.querySelector<HTMLElement>(".phone-shell")!;
    expect(shell.dataset.customTheme).toBe("true");
    expect(shell.dataset.customMotif).toBe("maze");
    expect(shell.style.getPropertyValue("--surface-2")).toBe("#111a3a");
    const custom = canvasElement.querySelector<HTMLElement>('.phone-section[data-custom-theme="true"]')!;
    expect(custom.dataset.customMotif).toBe("maze");
    expect(custom.querySelectorAll(".control-tile").length).toBeGreaterThan(0);
  },
};
