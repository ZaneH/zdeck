import { useEffect } from "react";
import type { CSSProperties } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent } from "storybook/test";
import { applyTheme } from "../lib/theme";
import { appearanceTokens, resolveDeckTheme } from "../lib/customThemes";
import { createDefaultDeck } from "../lib/deck";
import type { ThemePackageAppearance } from "../lib/themePackage";
import { ACCENTS, PRESENTATIONS } from "../lib/types";
import type { Control, Theme } from "../lib/types";
import type { PluginSnapshots } from "../lib/plugin";
import { ControlTile } from "./ControlTile";
import subwayStyles from "../styles.css?raw";

/**
 * The standard sample deck every built-in appearance is judged against. Keep this content
 * identical across themes so a preview shows the appearance, not different controls.
 */
const NORMAL_CONTROLS: Control[] = [
  { id: "sample-button", action: "obs-scene", label: "Camera", scene: "Camera" },
  { id: "sample-slider", action: "volume", label: "Speakers", volume: 62 },
  { id: "sample-dial", action: "volume", label: "Gain", volume: 38, presentation: "dial" },
  { id: "sample-switch", action: "plugin", label: "Studio mute", pluginId: "sample", pluginAction: "mute", pluginArgs: { enabled: true }, presentation: "toggle-switch" },
  { id: "sample-toggle", action: "plugin", label: "Arm relay", pluginId: "sample", pluginAction: "arm", pluginArgs: { armed: false }, presentation: "toggle-button" },
];
const STATE_CONTROLS: Control[] = [
  { id: "sample-value", action: "plugin", label: "Input level", pluginId: "sample", pluginAction: "level", pluginArgs: { level: 62 }, presentation: "value" },
  { id: "sample-unknown", action: "plugin", label: "Coolant", pluginId: "sample-unknown", pluginAction: "mute", pluginArgs: { enabled: false }, presentation: "toggle-switch" },
  { id: "sample-failed", action: "plugin", label: "Reactor", pluginId: "sample-failed", pluginAction: "level", pluginArgs: { level: 10 }, presentation: "value" },
];
const SAMPLE_CONTROLS = [...NORMAL_CONTROLS, ...STATE_CONTROLS];

const levelConfig = { level: { type: "integer" as const, minimum: 0, maximum: 100, control: { step: 1 }, choicesKey: "levels" } };
const levelValue = { id: "level", title: "Input level", config: levelConfig, stateKey: "levels", entityKey: "level" };
// Fixed observation time keeps the reading caption identical in every theme and screenshot.
const OBSERVED_AT_MS = 1_700_000_000_000;
const plugins: PluginSnapshots = {
  sample: {
    status: "connected", lastError: null,
    state: {
      muted: true, armed: false,
      levels: [{ value: 62, label: "Input", available: true, observation: { value: 62, unit: "%", observedAtMs: OBSERVED_AT_MS } }],
    },
    manifest: {
      id: "sample", version: "1.0.0", protocolVersion: 1,
      actions: [
        { id: "mute", title: "Studio mute", config: { enabled: { type: "boolean", control: { stateKey: "muted" } } } },
        { id: "arm", title: "Arm relay", config: { armed: { type: "boolean", control: { stateKey: "armed" } } } },
        { id: "level", title: "Input level", config: levelConfig },
      ],
      values: [levelValue],
    },
  },
  "sample-unknown": {
    status: "connected", lastError: null, state: {},
    manifest: {
      id: "sample-unknown", version: "1.0.0", protocolVersion: 1,
      actions: [{ id: "mute", title: "Coolant", config: { enabled: { type: "boolean", control: { stateKey: "muted" } } } }],
    },
  },
  "sample-failed": {
    status: "connected",
    lastError: { kind: "plugin", code: null, outcome: "not_started", message: "Reading failed.", hint: "Check the plugin." },
    state: { levels: [] },
    manifest: { id: "sample-failed", version: "1.0.0", protocolVersion: 1, actions: [levelValue], values: [levelValue] },
  },
};

const THEMES: Theme[] = ["dark", "light", "glass", "terminal", "macintosh", "subway"];
const THEME_LABEL: Record<Theme, string> = { dark: "Dark", light: "Light", glass: "Glass", terminal: "Wasteland Terminal", macintosh: "Classic Macintosh", subway: "Subway" };
// Signatures the theme stylesheet promises; a preview that misses them is not that appearance.
const TILE_RADIUS: Record<Theme, string> = { dark: "7px", light: "7px", glass: "30px", terminal: "2px", macintosh: "4px", subway: "0px" };
const BACKGROUND: Record<Theme, string> = { dark: "#18191b", light: "#f4f5f6", glass: "#15171b", terminal: "#0b0f08", macintosh: "#ffffff", subway: "#ffffff" };

type Viewport = "desktop" | "phone";

export function StandardFixture({ theme, viewport, customAppearance, themeSettings }: { theme: Theme; viewport: Viewport; customAppearance?: ThemePackageAppearance; themeSettings?: import("../lib/themeSettings").ThemePreferences }) {
  // The Storybook toolbar decorator applies its own theme after this story mounts; the args win.
  useEffect(() => { applyTheme(theme, ACCENTS[0].value); }, [theme]);
  const customStyle = customAppearance ? appearanceTokens(customAppearance) as CSSProperties : resolveDeckTheme({ ...createDefaultDeck(), theme }, [], themeSettings).style;
  const customAttributes = customAppearance ? { "data-custom-theme": "true", "data-custom-motif": customAppearance.motif } : {};
  // Inherited sections stay opaque, as in the editor and phone renderers.
  const customSectionAttributes = customAppearance ? { "data-custom-theme": "true" } : {};
  const customBackground = customAppearance ? "var(--custom-motif-image), var(--app-bg-image)" : "var(--app-bg-image)";
  const customBackgroundSize = customAppearance ? "320px 320px, auto" : undefined;
  const renderTiles = (controls: Control[]) => controls.map(control => (
    <ControlTile key={control.id} control={control} plugins={plugins}
      variant={viewport === "phone" ? "phone" : "editor"} appearance={theme} volume={62} />
  ));
  const caption = "Local preview only. No actions are sent.";
  if (viewport === "phone") return (
    <div data-theme={theme} data-appearance={theme} data-testid="theme-preview" {...customAttributes}
      style={{ minHeight: "100dvh", display: "grid", gridTemplateColumns: "minmax(0, 1fr)", placeItems: "start center", background: "var(--bg)", backgroundImage: customBackground, backgroundSize: customBackgroundSize, ...customStyle }}>
      <div className="phone-shell" data-theme={theme} data-appearance={theme} {...customAttributes} style={{ width: 390, maxWidth: "100%", ...customStyle }}>
        {/* Outside the scroller: a phone section fills the page, so anything below it would scroll away. */}
        <p className="phone-status">{caption}</p>
        <main className="phone-main">
          <div className="phone-page-heading"><h1>Theme preview</h1></div>
          <section className="phone-section" data-theme={theme} data-appearance={theme} {...customSectionAttributes} style={customStyle} aria-labelledby="theme-preview-heading">
            <h2 className="section-heading" id="theme-preview-heading">Standard controls</h2>
            <div className="phone-grid">{renderTiles(SAMPLE_CONTROLS)}</div>
          </section>
        </main>
      </div>
    </div>
  );
  // A 2-column section is wider and taller than the old 4x2 strip, so a desktop capture can
  // fill its frame without shrinking the controls. Glass keeps its own square grid geometry.
  const desktopGrid: CSSProperties = theme === "glass" ? {} : { gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gridAutoRows: 156 };
  return (
    <div data-theme={theme} data-appearance={theme} data-testid="theme-preview" {...customAttributes}
      style={{ minHeight: "100dvh", padding: 24, background: "var(--bg)", backgroundImage: customBackground, backgroundSize: customBackgroundSize, ...customStyle }}>
      {/* The exporter fits and centers this group inside the fixed capture viewport. */}
      <div data-testid="theme-preview-content" style={{ width: "fit-content" }}>
        <div style={{ display: "flex", alignItems: "flex-start", gap: 20 }}>
          <section className="deck-section" data-theme={theme} data-appearance={theme} {...customSectionAttributes} aria-labelledby="theme-preview-heading" style={{ width: 396, ...customStyle }}>
            <h2 className="section-heading" id="theme-preview-heading">Standard controls</h2>
            <div className="control-grid" style={desktopGrid}>{renderTiles(NORMAL_CONTROLS)}</div>
          </section>
          <section className="deck-section" data-theme={theme} data-appearance={theme} {...customSectionAttributes} aria-labelledby="theme-preview-states-heading" style={{ width: 396, ...customStyle }}>
            <h2 className="section-heading" id="theme-preview-states-heading">Readings and states</h2>
            <div className="control-grid" style={desktopGrid}>{renderTiles(STATE_CONTROLS)}</div>
          </section>
        </div>
        <p className="field-note" style={{ margin: "8px 0 0" }}>{caption}</p>
      </div>
    </div>
  );
}

const meta = {
  title: "Themes/Theme preview",
  excludeStories: ["StandardFixture"],
  component: StandardFixture,
  args: { theme: "dark", viewport: "desktop" },
  argTypes: {
    theme: { control: "inline-radio", options: THEMES, labels: THEME_LABEL },
    viewport: { control: "inline-radio", options: ["desktop", "phone"] },
  },
  parameters: { layout: "fullscreen" },
} satisfies Meta<typeof StandardFixture>;
export default meta;
type Story = StoryObj<typeof meta>;

function expectInside(rect: DOMRect, bounds: DOMRect, edge = 1) {
  expect(rect.left).toBeGreaterThanOrEqual(bounds.left - edge);
  expect(rect.right).toBeLessThanOrEqual(bounds.right + edge);
  expect(rect.top).toBeGreaterThanOrEqual(bounds.top - edge);
  expect(rect.bottom).toBeLessThanOrEqual(bounds.bottom + edge);
}

function luminance(color: string): number {
  // color(srgb …) serializes 0-1 channels; color-mix resolves to that form in Chromium.
  const scale = color.startsWith("color(") ? 255 : 1;
  const [r, g, b] = color.match(/[\d.]+/g)!.slice(0, 3).map(value => Number(value) * scale);
  const channel = (value: number) => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}
function contrastRatio(a: string, b: string): number {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}
// Resolve a token to the color the browser actually paints, not the custom-property text.
function tokenColor(host: HTMLElement, value: string): string {
  const probe = document.createElement("span");
  probe.style.color = value;
  host.appendChild(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

/**
 * Subway must keep the saved accent on action tiles, yet every small mark (grip, dial arc,
 * toggle, on-tile edge) must clear 3:1 on the flat fields it touches for all five accents.
 */
async function assertSubwayAccentContrast(canvasElement: HTMLElement) {
  const fixture = canvasElement.querySelector<HTMLElement>('[data-testid="theme-preview"]')!;
  const section = fixture.querySelector<HTMLElement>(".deck-section")!;
  const background = getComputedStyle(section).backgroundColor;
  const tiles = Array.from(section.querySelectorAll<HTMLElement>(".control-tile"));
  const [button, , dialTile, switchTile] = tiles;
  const buttonLabel = button.querySelector<HTMLElement>(".tile-label")!;
  // The tile transitions background-color; measure the resolved paint, not a tween.
  button.style.transition = "none";
  // Live :hover is unreliable in the browser runner; resolve the real hover rule's paint instead.
  const hoverRule = Array.from(document.styleSheets).flatMap(sheet => {
    try { return Array.from(sheet.cssRules); } catch { return []; }
  }).find((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule
    && rule.selectorText.includes('[data-appearance="subway"]')
    && rule.selectorText.includes('[data-presentation="button"]')
    && rule.selectorText.includes(":hover"))?.style;
  expect(hoverRule?.backgroundColor).toContain("var(--accent)");
  for (const { name, value } of ACCENTS) {
    fixture.style.setProperty("--accent", value);
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const label = `${name} (${value})`;
    const saved = tokenColor(section, value);
    const control = tokenColor(section, "var(--control-accent)");
    // The saved accent still fills the action tile; the small marks use its darkened derivation.
    expect(getComputedStyle(button).backgroundColor, label).toBe(saved);
    expect(contrastRatio(getComputedStyle(buttonLabel).color, saved), `${label} action tile ink`).toBeGreaterThanOrEqual(4.5);
    const hoverProbe = document.createElement("span");
    hoverProbe.style.backgroundColor = hoverRule!.backgroundColor;
    section.appendChild(hoverProbe);
    const hovered = getComputedStyle(hoverProbe).backgroundColor;
    hoverProbe.remove();
    expect(contrastRatio(getComputedStyle(buttonLabel).color, hovered), `${label} action tile hover ink`).toBeGreaterThanOrEqual(4.5);
    expect(luminance(hovered), `${label} hover darkens`).toBeLessThan(luminance(saved));
    // Square grip on the flat gray track, and the flat dial ring on its pale face and hub.
    expect(contrastRatio(control, tokenColor(section, "var(--surface-3)")), `${label} grip vs track`).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(control, tokenColor(section, "var(--surface-2)")), `${label} dial arc vs face`).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(control, tokenColor(section, "var(--surface)")), `${label} dial arc vs hub`).toBeGreaterThanOrEqual(3);
    expect(getComputedStyle(dialTile.querySelector(".dial-scale-value")!).stroke, label).toBe(control);
    // On switch: the accent track carries a near-white knob, and the tile edge is the same mark.
    const track = tokenColor(section, "var(--control-accent)");
    const knob = tokenColor(section, "var(--surface)");
    expect(contrastRatio(knob, track), `${label} toggle knob vs track`).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(track, background), `${label} toggle track vs section`).toBeGreaterThanOrEqual(3);
    expect(getComputedStyle(switchTile).outlineColor, label).toBe(control);
    expect(contrastRatio(getComputedStyle(switchTile).outlineColor, background), `${label} tile edge vs section`).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(control, getComputedStyle(switchTile).backgroundColor), `${label} tile mark vs tile`).toBeGreaterThanOrEqual(3);
  }
  button.style.transition = "";
  fixture.style.removeProperty("--accent");
}

// Glass capsules and modules keep their labels, bodies and 44px targets inside the tile.
// Check the inner content, not only the tile box.
function assertGlassSpacing(sections: HTMLElement[]) {
  const tiles = sections.flatMap(part => Array.from(part.querySelectorAll<HTMLElement>(".control-tile")));
  for (const tile of tiles) {
    const box = tile.getBoundingClientRect();
    // Capsule content clears the curved edge by at least the narrow-phone inset.
    // The full-bleed slider centers its icon circle rather than insetting it from an edge.
    const inset = tile.dataset.shape === "capsule" ? 13 : tile.dataset.shape === "slider" ? 0 : 16;
    const icon = tile.querySelector<HTMLElement>(".tile-icon");
    const label = tile.querySelector<HTMLElement>(".tile-label");
    const labelVisible = !!label && getComputedStyle(label).display !== "none";
    if (icon && getComputedStyle(icon).display !== "none") {
      const iconBox = icon.getBoundingClientRect();
      expect(iconBox.left).toBeGreaterThanOrEqual(box.left + inset - 1);
      expect(iconBox.top).toBeGreaterThanOrEqual(box.top - 1);
      if (labelVisible) {
        const labelBox = label!.getBoundingClientRect();
        // Stacked module labels (icon above, label below) have no side-by-side gap to check.
        if (labelBox.top < iconBox.bottom && labelBox.bottom > iconBox.top) {
          expect(labelBox.left - iconBox.right).toBeGreaterThanOrEqual(5);
        }
        expect(labelBox.left).toBeGreaterThanOrEqual(box.left + inset - 1);
        expect(labelBox.right).toBeLessThanOrEqual(box.right - inset + 1);
        expect(labelBox.top).toBeGreaterThanOrEqual(box.top + 4);
      }
    }
    const labelBox = labelVisible ? label!.getBoundingClientRect() : null;
    const belowLabel = (rect: DOMRect) => {
      if (labelBox) expect(rect.top - labelBox.bottom).toBeGreaterThanOrEqual(4);
    };
    const toggle = tile.querySelector<HTMLElement>(".tile-toggle");
    if (toggle) {
      const toggleBox = toggle.getBoundingClientRect();
      expect(toggleBox.height).toBeGreaterThanOrEqual(44);
      expectInside(toggleBox, box);
      for (const selector of [".toggle-track", ".toggle-state"]) {
        const part = tile.querySelector<HTMLElement>(selector);
        if (!part) continue;
        const partBox = part.getBoundingClientRect();
        if (partBox.width === 0) continue;
        expectInside(partBox, box);
        belowLabel(partBox);
      }
    }
    const dial = tile.querySelector<HTMLElement>(".dial-face");
    if (dial) {
      const dialBox = dial.getBoundingClientRect();
      expect(dialBox.width).toBeGreaterThanOrEqual(44);
      expect(dialBox.height).toBeGreaterThanOrEqual(44);
      expectInside(dialBox, box);
      if (labelBox) expect(dialBox.top - labelBox.bottom).toBeGreaterThanOrEqual(6);
      const readout = tile.querySelector<HTMLElement>(".volume-readout");
      if (readout) {
        const readoutBox = readout.getBoundingClientRect();
        expectInside(readoutBox, box);
        belowLabel(readoutBox);
        expect(readoutBox.top - dialBox.bottom).toBeGreaterThanOrEqual(6);
      }
    }
    const reading = tile.querySelector<HTMLElement>(".tile-reading");
    if (reading) {
      for (const selector of [".tile-reading", ".tile-reading output", ".reading-time"]) {
        const part = tile.querySelector<HTMLElement>(selector);
        if (part) expectInside(part.getBoundingClientRect(), box);
      }
      belowLabel(reading.querySelector<HTMLElement>("output")!.getBoundingClientRect());
    }
  }
}

async function assertPreview(canvasElement: HTMLElement, theme: Theme, viewport: Viewport) {
  const fixture = canvasElement.querySelector<HTMLElement>('[data-testid="theme-preview"]')!;
  const sections = Array.from(fixture.querySelectorAll<HTMLElement>(".deck-section, .phone-section"));
  const section = sections[0] ?? fixture;
  // Desktop shows normal controls and state examples side by side; phone keeps one section.
  expect(sections).toHaveLength(viewport === "desktop" ? 2 : 1);
  // The theme must be scoped to this fixture, whatever the Storybook toolbar left on the page.
  expect(fixture.dataset.theme).toBe(theme);
  expect(fixture.dataset.appearance).toBe(theme);
  expect(getComputedStyle(section).getPropertyValue("--tile-radius").trim()).toBe(TILE_RADIUS[theme]);
  expect(getComputedStyle(section).getPropertyValue("--bg").trim()).toBe(BACKGROUND[theme]);
  // Outside the boundary the page keeps its own appearance instead of leaking the fixture's.
  const pageTheme = document.documentElement.dataset.theme as Theme;
  expect(getComputedStyle(document.body).getPropertyValue("--tile-radius").trim()).toBe(TILE_RADIUS[pageTheme]);

  expect(section.classList.contains(viewport === "phone" ? "phone-section" : "deck-section")).toBe(true);
  const tiles = sections.flatMap(part => Array.from(part.querySelectorAll<HTMLElement>(".control-tile")));
  expect(tiles).toHaveLength(SAMPLE_CONTROLS.length);
  for (const presentation of PRESENTATIONS) expect(tiles.map(tile => tile.dataset.presentation)).toContain(presentation);
  expect(tiles[6].querySelector(".tile-toggle")!.textContent).toContain("State unknown");
  expect(tiles[7].querySelector(".tile-reading output")!.textContent).toContain("Reading failed");
  // Presentation belongs to the appearance, not to the story: Glass rounds and blurs its material,
  // Wasteland Terminal squares its instruments and switches to the mono face.
  if (theme === "glass") {
    expect(getComputedStyle(tiles[0]).borderTopLeftRadius).toBe("30px");
    const supported = CSS.supports("backdrop-filter", "blur(1px)") || CSS.supports("-webkit-backdrop-filter", "blur(1px)");
    if (supported) expect(getComputedStyle(tiles[0]).getPropertyValue("backdrop-filter") || getComputedStyle(tiles[0]).getPropertyValue("-webkit-backdrop-filter")).toContain("blur");
    expect(getComputedStyle(section).fontFamily).toContain("Segoe UI");
    // The on surface needs dark ink in every slot, not only in the switch body.
    for (const selector of [".tile-icon", ".tile-label", ".toggle-state"]) {
      expect(getComputedStyle(tiles[3].querySelector<HTMLElement>(selector)!).color).toBe("rgb(32, 35, 40)");
    }
    expect(getComputedStyle(tiles[3]).backgroundImage).not.toBe(getComputedStyle(tiles[4]).backgroundImage);
  } else if (theme === "terminal") {
    expect(getComputedStyle(tiles[0]).borderTopLeftRadius).toBe("2px");
    expect(getComputedStyle(section).fontFamily).toContain("monospace");
  } else if (theme === "subway") {
    const tile = tiles[0];
    const tileStyle = getComputedStyle(tile);
    // Metro is flat: square fields, no gradient, shadow, blur or bundled font.
    expect(tileStyle.borderTopLeftRadius).toBe("0px");
    expect(getComputedStyle(section).fontFamily).toContain("Segoe UI");
    expect(getComputedStyle(section.querySelector(".section-heading")!).textTransform).toBe("uppercase");
    expect(getComputedStyle(tiles[5].querySelector(".tile-reading output")!).fontWeight).toBe("200");
    expect(tileStyle.backgroundImage).toBe("none");
    expect(tileStyle.boxShadow).toBe("none");
    expect(tileStyle.getPropertyValue("backdrop-filter") || tileStyle.getPropertyValue("-webkit-backdrop-filter")).toBe("none");
    expect(getComputedStyle(tiles[1]).backgroundImage).toBe("none");
    expect(getComputedStyle(tiles[1]).boxShadow).toBe("none");
    expect(getComputedStyle(tiles[3]).backgroundImage).toBe("none");
    // The saved accent fills the action tile and the dialog/indicator, not a private palette.
    const probe = document.createElement("span");
    probe.style.color = "var(--accent)";
    section.appendChild(probe);
    const accent = getComputedStyle(probe).color;
    probe.remove();
    expect(tileStyle.backgroundColor).toBe(accent);
    // Flat ring dial with a darkened accent arc, ink needle and a readable value.
    const controlAccent = tokenColor(section, "var(--control-accent)");
    expect(controlAccent).not.toBe(accent);
    const dial = tiles[2].querySelector<HTMLElement>(".dial-face")!;
    expect(getComputedStyle(dial).borderRadius).toBe("50%");
    expect(getComputedStyle(dial).backgroundImage).toBe("none");
    expect(getComputedStyle(dial, "::before").borderRadius).toBe("50%");
    expect(getComputedStyle(dial, "::before").boxShadow).toBe("none");
    expect(getComputedStyle(tiles[2].querySelector(".dial-scale-value")!).stroke).toBe(controlAccent);
    expect(getComputedStyle(tiles[2].querySelector(".dial-indicator")!, "::before").borderRadius).toBe("0px");
    expect(tiles[2].querySelector(".volume-readout")!.textContent).toContain("62");
    // Square slider grips are declared for WebKit and Gecko, not only one engine.
    const slider = tiles[1].querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(getComputedStyle(slider).writingMode).not.toBe("vertical-lr");
    expect(getComputedStyle(section).getPropertyValue("--slider-thumb-radius").trim()).toBe("0px");
    for (const pseudo of ["::-webkit-slider-thumb", "::-moz-range-thumb"]) {
      const grip = subwayStyles.split("\n").find(line => line.includes(`[data-appearance="subway"] .tile-volume input${pseudo}`));
      expect(grip, pseudo).toContain("border-radius: 0");
    }
    expect(getComputedStyle(tiles[3].querySelector(".toggle-track")!).borderRadius).toBe("0px");
    expect(getComputedStyle(tiles[3]).outlineColor).toBe(controlAccent);
    const dialControl = tiles[2].querySelector<HTMLElement>('[role="slider"]')!;
    const before = Number(dialControl.getAttribute("aria-valuenow"));
    dialControl.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(Number(dialControl.getAttribute("aria-valuenow"))).toBe(before + 1);
    await userEvent.keyboard("{ArrowLeft}");
    dialControl.blur();
    if (viewport === "phone") {
      fixture.style.width = "320px";
      expect(fixture.querySelector(".phone-shell")!.getBoundingClientRect().width).toBeLessThanOrEqual(320);
      for (const part of sections) {
        const bounds = part.getBoundingClientRect();
        for (const partTile of part.querySelectorAll<HTMLElement>(".control-tile")) expectInside(partTile.getBoundingClientRect(), bounds);
      }
      fixture.style.width = "";
    }
  } else if (theme === "macintosh") {
    expect(getComputedStyle(tiles[0]).borderTopLeftRadius).toBe("4px");
    expect(getComputedStyle(section).fontFamily).toContain("ChicagoFLF");
    expect(getComputedStyle(tiles[0]).getPropertyValue("--control-accent").trim()).toBe("#000");
    expect(getComputedStyle(section.querySelector(".section-heading")!, "::before").backgroundImage).toContain("repeating-linear-gradient");
    expect(getComputedStyle(tiles[2].querySelector(".dial-face")!).backgroundImage).toContain("repeating-conic-gradient");
    expect(getComputedStyle(tiles[3].querySelector(".toggle-track")!).borderRadius).toBe("0px");
    const dial = tiles[2].querySelector<HTMLElement>('[role="slider"]')!;
    const before = Number(dial.getAttribute("aria-valuenow"));
    dial.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(Number(dial.getAttribute("aria-valuenow"))).toBe(before + 1);
    await userEvent.keyboard("{ArrowLeft}");
    dial.blur();
    if (viewport === "phone") {
      fixture.style.width = "320px";
      expect(fixture.querySelector(".phone-shell")!.getBoundingClientRect().width).toBeLessThanOrEqual(320);
      for (const tile of tiles) expectInside(tile.getBoundingClientRect(), section.getBoundingClientRect());
      fixture.style.width = "";
    }
  } else {
    expect(getComputedStyle(tiles[0]).borderTopLeftRadius).toBe("7px");
  }

  // No overflow: every tile is fully visible and inside the section it belongs to.
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  expect(document.documentElement.scrollHeight).toBeLessThanOrEqual(window.innerHeight + 1);
  for (const part of sections) {
    expect(part.querySelector(".phone-grid, .control-grid")!.children.length).toBeGreaterThan(0);
    const bounds = part.getBoundingClientRect();
    expect(bounds.right).toBeLessThanOrEqual(window.innerWidth + 1);
    for (const tile of part.querySelectorAll<HTMLElement>(".control-tile")) {
      const box = tile.getBoundingClientRect();
      expect(box.width).toBeGreaterThan(0);
      expect(box.left).toBeGreaterThanOrEqual(-1);
      expect(box.right).toBeLessThanOrEqual(window.innerWidth + 1);
      expect(box.bottom).toBeLessThanOrEqual(window.innerHeight + 1);
      expect(box.right).toBeLessThanOrEqual(bounds.right + 1);
    }
  }
  if (theme === "glass") {
    assertGlassSpacing(sections);
    // Narrow phones must keep the same inset and spacing, not just avoid page overflow.
    const shell = fixture.querySelector<HTMLElement>(".phone-shell");
    if (viewport === "phone" && shell) {
      const width = shell.style.width;
      shell.style.width = "320px";
      assertGlassSpacing(sections);
      shell.style.width = width;
    }
  }
}

function play(theme: Theme, viewport: Viewport): NonNullable<Story["play"]> {
  return async ({ canvasElement }) => assertPreview(canvasElement, theme, viewport);
}

// One story per built-in appearance and viewport, so every appearance is rendered and checked.
export const DarkDesktop: Story = { args: { theme: "dark", viewport: "desktop" }, play: play("dark", "desktop") };
export const DarkPhone: Story = { args: { theme: "dark", viewport: "phone" }, play: play("dark", "phone") };
export const LightDesktop: Story = { args: { theme: "light", viewport: "desktop" }, play: play("light", "desktop") };
export const LightPhone: Story = { args: { theme: "light", viewport: "phone" }, play: play("light", "phone") };
export const GlassDesktop: Story = { args: { theme: "glass", viewport: "desktop" }, play: play("glass", "desktop") };
export const GlassPhone: Story = { args: { theme: "glass", viewport: "phone" }, play: play("glass", "phone") };
export const TerminalDesktop: Story = { args: { theme: "terminal", viewport: "desktop" }, play: play("terminal", "desktop") };
export const TerminalPhone: Story = { args: { theme: "terminal", viewport: "phone" }, play: play("terminal", "phone") };
export const MacintoshDesktop: Story = { args: { theme: "macintosh", viewport: "desktop" }, play: play("macintosh", "desktop") };
export const MacintoshPhone: Story = { args: { theme: "macintosh", viewport: "phone" }, play: play("macintosh", "phone") };
export const SubwayDesktop: Story = { args: { theme: "subway", viewport: "desktop" }, play: play("subway", "desktop") };
export const SubwayPhone: Story = { args: { theme: "subway", viewport: "phone" }, play: play("subway", "phone") };
export const SubwayDarkDesktop: Story = {
  args: { theme: "subway", viewport: "desktop", themeSettings: { values: { "builtin:subway": { appearance: "dark" } }, appAppearance: "dark" } },
  play: async ({ canvasElement }) => {
    const section = canvasElement.querySelector<HTMLElement>(".deck-section")!;
    expect(getComputedStyle(section).backgroundColor).toBe("rgb(0, 0, 0)");
    expect(getComputedStyle(section).colorScheme).toBe("dark");
    await assertSubwayAccentContrast(canvasElement);
  },
};
export const SubwayDarkPhone: Story = {
  args: { theme: "subway", viewport: "phone", themeSettings: { values: { "builtin:subway": { appearance: "dark" } }, appAppearance: "dark" } },
  play: async ({ canvasElement }) => {
    const section = canvasElement.querySelector<HTMLElement>(".phone-section")!;
    expect(getComputedStyle(section).backgroundColor).toBe("rgb(0, 0, 0)");
    expect(getComputedStyle(section).colorScheme).toBe("dark");
    expect(getComputedStyle(section.querySelector(".control-tile")!).borderRadius).toBe("0px");
  },
};
export const SubwayAccentContrast: Story = {
  args: { theme: "subway", viewport: "desktop" },
  play: async ({ canvasElement }) => assertSubwayAccentContrast(canvasElement),
};
