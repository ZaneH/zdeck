import { useState, type CSSProperties } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import sample from "../../packages/themes/midnight-maze.zdeck-theme.json";
import appCss from "../styles.css?inline";
import { createDefaultDeck, setCustomTheme, setTheme } from "../lib/deck";
import { resolveDeckTheme, type InstalledTheme } from "../lib/customThemes";
import { parseStyleThemeSource } from "../lib/styleThemeArchive";
import { presentationProfiles } from "../lib/themePresentation";
import { parsePluginManifest, type PluginSnapshots } from "../lib/plugin";
import spotifyManifest from "../../plugins/spotify/manifest.json";
import homeAssistantManifest from "../../plugins/home-assistant/manifest.json";
import type { Control } from "../lib/types";
import { ControlTile } from "./ControlTile";
import { IsolatedThemeSurface } from "./IsolatedThemeSurface";

const parsedMaze = parseStyleThemeSource(JSON.stringify(sample));
if (!parsedMaze) throw new Error("Invalid bundled Midnight Maze package");
const maze: InstalledTheme = {
  package: parsedMaze.package,
  source: parsedMaze.source,
  reference: { id: sample.id, version: sample.version, digest: "0".repeat(64) },
};
const deck = createDefaultDeck();
const themes = ["dark", "light", "macintosh", "subway", "glass", "terminal", "midnight-maze"] as const;
const resolved = themes.map(name => ({ name, theme: name === "midnight-maze"
  ? resolveDeckTheme(setCustomTheme(deck, maze.reference, "dark"), [maze])
  : resolveDeckTheme(setTheme(deck, name), []) }));
const plugins: PluginSnapshots = {
  spotify: { status: "connected", lastError: null, state: {}, manifest: parsePluginManifest(spotifyManifest)! },
  "home-assistant": { status: "connected", lastError: null,
    state: { "brightness-entities": [{ value: 1, label: "Desk lamp", available: true }] },
    manifest: parsePluginManifest(homeAssistantManifest)! },
  mixer: { status: "connected", lastError: null, state: {},
    manifest: { id: "mixer", version: "1.0.0", protocolVersion: 1, actions: [{ id: "level", title: "Level",
      config: { amount: { type: "integer", minimum: -20, maximum: 100, control: { step: 1 } } } }] } },
};
const controls: Control[] = [
  { id: "volume", action: "volume", label: "Volume", volume: 100, presentation: "dial" },
  { id: "spotify", action: "plugin", label: "Spotify volume", pluginId: "spotify", pluginAction: "set-volume",
    pluginArgs: { volume: 100 }, presentation: "dial" },
  { id: "ha", action: "plugin", label: "HA brightness", pluginId: "home-assistant", pluginAction: "brightness",
    pluginArgs: { entity: 1, brightness: 100 }, presentation: "dial" },
  ...[100, -20].map(amount => ({
    id: `mixer-${amount}`, action: "plugin" as const, label: "Mixer", pluginId: "mixer", pluginAction: "level",
    pluginArgs: { amount }, presentation: "dial" as const,
  })),
  { id: "explicit", action: "volume", label: "Explicit two", volume: 100, presentation: "dial", columnSpan: 2 },
];

function ThemeDials() {
  const [events, setEvents] = useState(0);
  return <><output data-testid="theme-dial-events">{events}</output>{resolved.map(({ name, theme }) => {
    const profile = theme.surface?.presentation ?? presentationProfiles[theme.appearance];
    const content = <div data-testid={name}>
      {(["editor", "phone"] as const).map(variant => <section key={variant}
        className={variant === "editor" ? "deck-section" : "phone-section"}
        data-theme={theme.appearance} data-appearance={theme.appearance} style={theme.style}>
        <div className={variant === "editor" ? "control-grid" : "phone-grid"}
          style={{ width: variant === "editor" ? 800 : 400, "--grid-columns": variant === "editor" ? 4 : 2,
            gridTemplateColumns: `repeat(${variant === "editor" ? 4 : 2}, minmax(0, 1fr))` } as CSSProperties}>
          {controls.map(control => <ControlTile key={control.id} control={control} plugins={plugins} variant={variant}
            appearance={theme.appearance} presentationProfile={profile} semantics="remote" volume={100}
            onVolumeChange={() => setEvents(n => n + 1)} onVolumeCommit={() => setEvents(n => n + 1)} />)}
        </div>
      </section>)}
    </div>;
    return theme.surface && "css" in theme.surface
      ? <IsolatedThemeSurface key={name} title={name} stylesheets={[appCss, theme.surface.css]} style={{ width: 850 }}>{content}</IsolatedThemeSurface>
      : <div key={name}>{content}</div>;
  })}</>;
}
const meta = { title: "Controls/Responsive theme dials", component: ThemeDials, parameters: { layout: "padded" } } satisfies Meta<typeof ThemeDials>;
export default meta;
type Story = StoryObj<typeof meta>;

export const MeasuredAutoMinima: Story = {
  play: async ({ canvasElement }) => {
    await document.fonts.load("13px Geist");
    await document.fonts.load("13px ChicagoFLF");
    await document.fonts.ready;
    expect(document.fonts.check("13px Geist")).toBe(true);
    expect(document.fonts.check("13px ChicagoFLF")).toBe(true);
    for (const { name, theme } of resolved) {
      const frame = canvasElement.querySelector<HTMLIFrameElement>(`iframe[title="${name}"]`);
      await waitFor(() => expect((frame?.contentDocument ?? document).querySelector(`[data-testid="${name}"]`)).toBeTruthy());
      const doc = frame?.contentDocument ?? document;
      await doc.fonts.ready;
      const root = doc.querySelector<HTMLElement>(`[data-testid="${name}"]`)!;
      const profile = theme.surface?.presentation ?? presentationProfiles[theme.appearance];
      if (name === "midnight-maze") expect(profile).toBe(parsedMaze.presentation);
      const rule = profile.rules.find(rule => rule.match.presentation === "dial")!;
      const stacked = name === "glass";
      const minimum = rule.minWidth!;
      for (const grid of root.querySelectorAll<HTMLElement>(".control-grid, .phone-grid")) {
        const columns = grid.classList.contains("control-grid") ? 4 : 2;
        // The phone's compact row must fit too, independently of this test viewport's orientation.
        grid.style.gridAutoRows = columns === 4 ? "96px" : "100px";
        const tiles = [...grid.querySelectorAll<HTMLElement>("article")];
        expect(tiles).toHaveLength(controls.length);
        expect(tiles.map(tile => tile.querySelector('.volume-readout')!.textContent)).toEqual(["100%", "100", "100", "100", "-20", "100%"]);
        for (const tile of tiles) expect(tile.querySelector('[role="slider"]')).toHaveAttribute("aria-disabled", "false");
        const order = tiles.map(tile => tile.dataset.controlId);
        const span = (tile: HTMLElement) => Number(getComputedStyle(tile).getPropertyValue("--column-span"));
        // Exercise actual available columns, including a one-column narrow grid.
        for (const count of [columns, 1, columns]) {
          grid.style.gridTemplateColumns = `repeat(${count}, minmax(0, 1fr))`;
          grid.style.setProperty("--grid-columns", String(count));
          for (const cell of stacked ? [96, 200] : [minimum - 1, minimum, 200]) {
            grid.style.width = `${count * cell + (count - 1) * parseFloat(getComputedStyle(grid).columnGap)}px`;
            await waitFor(() => expect(span(tiles[0]), `${name} ${columns}/${count} columns, ${cell}px cells`).toBe(stacked || cell < minimum ? 2 : 1));
            expect(span(tiles.at(-1)!)).toBe(2);
            const gridBox = grid.getBoundingClientRect();
            for (const tile of tiles) {
              expect(tile.getBoundingClientRect().right).toBeLessThanOrEqual(gridBox.right + 0.1);
              expect(tile.getBoundingClientRect().left).toBeGreaterThanOrEqual(gridBox.left - 0.1);
              if (count === 1) expect(getComputedStyle(tile).gridColumnStart).toBe("span 1");
            }
            expect([...grid.children].map(tile => (tile as HTMLElement).dataset.controlId)).toEqual(order);
            expect(canvasElement.querySelector('[data-testid="theme-dial-events"]')!.textContent).toBe("0");
            // A single column narrower than the minimum cannot fit by growing a span.
            if (!stacked && cell < minimum && count === 1) continue;
            for (const tile of tiles.slice(0, -1)) {
              const box = tile.getBoundingClientRect();
              const face = tile.querySelector<HTMLElement>(".dial-face")!;
              const dial = face.getBoundingClientRect();
              const readout = tile.querySelector(".volume-readout")!.getBoundingClientRect();
              const heading = tile.querySelector(".tile-primary")!.getBoundingClientRect();
              expect(tile.scrollWidth, `${name} width`).toBeLessThanOrEqual(tile.clientWidth);
              // Rotated SVG boxes over-report scrollHeight; check the painted face/readout and focus clearance.
              expect(heading.top).toBeGreaterThanOrEqual(box.top);
              expect(heading.bottom).toBeLessThanOrEqual(box.bottom);
              expect(dial.left - box.left).toBeGreaterThanOrEqual(5);
              expect(box.right - dial.right).toBeGreaterThanOrEqual(5);
              expect(dial.top - heading.bottom, `${name} ${tile.dataset.controlId} ${tile.dataset.variant} ${count}/${cell} heading separation`).toBeGreaterThanOrEqual(0);
              expect(dial.top - box.top).toBeGreaterThanOrEqual(5);
              expect(box.bottom - dial.bottom).toBeGreaterThanOrEqual(5);
              expect(readout.right).toBeLessThanOrEqual(box.right - 12);
              expect(readout.bottom).toBeLessThanOrEqual(box.bottom - 5);
              if (stacked) {
                expect(readout.top - dial.bottom).toBeGreaterThanOrEqual(6);
                expect(Number(getComputedStyle(tile).getPropertyValue("--row-span"))).toBe(2);
              } else {
                const row = getComputedStyle(tile.querySelector(".tile-dial")!);
                const style = getComputedStyle(tile);
                const required = dial.width + readout.width + parseFloat(row.columnGap)
                  + parseFloat(row.paddingLeft) + parseFloat(row.paddingRight)
                  + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
                // System-font metrics vary by platform; the declared minimum must fit on each.
                expect(Math.ceil(required), `${name} measured minimum`).toBeLessThanOrEqual(minimum);
                expect(readout.left - dial.right).toBeGreaterThanOrEqual(parseFloat(row.columnGap) - 0.1);
              }
            }
          }
        }
        const face = tiles[0].querySelector<HTMLElement>(".dial-face")!;
        face.focus();
        await userEvent.setup({ document: doc }).keyboard("{Tab}{Shift>}{Tab}{/Shift}");
        expect(doc.activeElement, `${name} keyboard focus`).toBe(face);
        expect(getComputedStyle(face).outlineWidth).toBe("2px");
      }
    }
    expect(canvasElement.querySelector('[data-testid="theme-dial-events"]')!.textContent).toBe("0");
  },
};
