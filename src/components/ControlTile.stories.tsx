import { useState, type CSSProperties } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import { ControlTile } from "./ControlTile";
import type { Control, Presentation } from "../lib/types";
import type { PluginSnapshots } from "../lib/plugin";
import { presentationProfiles } from "../lib/themePresentation";

const controls: Control[] = [
  { id: "story-scene", action: "obs-scene", label: "Camera", scene: "Camera" },
  { id: "story-mic", action: "mic-mute", label: "Microphone" },
  { id: "story-media", action: "media-play-pause", label: "Play / pause" },
  { id: "story-volume", action: "volume", label: "Speakers", volume: 50 },
  { id: "story-plugin", action: "plugin", label: "Spotify · next", pluginId: "spotify", pluginAction: "next", pluginArgs: {} },
];
function TileExample({ control, disabled = false, selected = false }: { control: Control; disabled?: boolean; selected?: boolean }) {
  const [volume, setVolume] = useState(control.action === "volume" ? control.volume : 50);
  const [presses, setPresses] = useState(0);
  const [commits, setCommits] = useState(0);
  return <div>
    <ControlTile control={control} variant={selected ? "editor" : "phone"} selected={selected} volume={volume}
      disabled={disabled} onPrimary={() => setPresses((n) => n + 1)} onVolumeChange={setVolume}
      onVolumeCommit={() => setCommits((n) => n + 1)} />
    <p className="field-note" role="status">Local only · presses {presses} · volume commits {commits}</p>
  </div>;
}
const meta = { title: "Controls/Control tile", component: ControlTile,
  args: { control: controls[0], variant: "phone", volume: 50 },
  parameters: { layout: "padded" } } satisfies Meta<typeof ControlTile>;
export default meta;
type Story = StoryObj<typeof meta>;
export const AllActions: Story = { render: () => <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: 12, maxWidth: 900 }}>
  {controls.map((control) => <TileExample key={control.id} control={control} />)}
</div> };
export const Busy: Story = { args: { busy: true, disabled: true, semantics: "remote" },
  decorators: [(Story) => <div style={{ maxWidth: 240 }}><Story /></div>] };
export const Disabled: Story = { render: () => <div style={{ maxWidth: 240 }}><TileExample control={controls[1]} disabled /></div> };
export const SelectedEditor: Story = {
  render: () => <div style={{ display: "grid", gap: 20, maxWidth: 300 }}>
    {(["plain", "glass", "terminal", "macintosh", "subway"] as const).map(appearance => <section key={appearance} className="deck-section" data-appearance={appearance} aria-label={appearance}>
      <TileExample control={controls[0]} selected />
      <TileExample control={controls[1]} />
    </section>)}
  </div>,
  play: async ({ canvasElement }) => {
    const selected = canvasElement.querySelectorAll<HTMLElement>(".control-tile.is-selected");
    expect(selected).toHaveLength(5);
    for (const tile of selected) {
      const style = getComputedStyle(tile);
      const focus = document.createElement("span");
      focus.style.color = "var(--focus)";
      tile.append(focus);
      const appearance = tile.closest("[data-appearance]")?.getAttribute("data-appearance");
      await waitFor(() => expect(style.borderColor, `${appearance} selection`).toBe(getComputedStyle(focus).color));
      await userEvent.hover(tile);
      await waitFor(() => expect(style.borderColor, `${appearance} hovered selection`).toBe(getComputedStyle(focus).color));
      await userEvent.unhover(tile);
      focus.remove();
      expect(style.borderStyle).toBe("solid");
      expect(style.borderWidth).toBe("1px");
      expect(style.outlineStyle).toBe("none");
    }
    for (const tile of canvasElement.querySelectorAll<HTMLElement>(".control-tile:not(.is-selected)")) {
      expect(getComputedStyle(tile).outlineStyle).toBe("none");
    }
  },
};
export const LongLabel: Story = { render: () => <div style={{ width: 200, maxWidth: "100%" }}>
  <TileExample control={{ ...controls[0], label: "A deliberately long control label to check wrapping and truncation" }} />
</div> };
const presentationPlugins: PluginSnapshots = { mixer: { status: "connected", lastError: null, state: { powered: false },
  manifest: { id: "mixer", version: "1.0.0", protocolVersion: 1, actions: [
    { id: "level", title: "Monitor level", config: { amount: { type: "integer", minimum: -20, maximum: 100, control: { step: 5 } } } },
    { id: "power", title: "Monitor power", config: { enabled: { type: "boolean", control: { stateKey: "powered" } } } },
  ] },
} };
function PresentationExample({ presentation, busy = false, disabled = false, unknown = false }: { presentation: Presentation; busy?: boolean; disabled?: boolean; unknown?: boolean }) {
  const [plugins, setPlugins] = useState(presentationPlugins);
  const [target, setTarget] = useState<number | null>(null);
  const boolean = presentation.startsWith("toggle");
  const control: Control = boolean
    ? { id: presentation, label: "Monitor power", action: "plugin", pluginId: "mixer", pluginAction: "power", pluginArgs: { enabled: false }, presentation }
    : { id: presentation, label: "Monitor level", action: "plugin", pluginId: "mixer", pluginAction: "level", pluginArgs: { amount: 50 }, presentation };
  const snapshots = unknown ? { mixer: { ...plugins.mixer, state: {} } } : plugins;
  return <div style={{ width: "100%", maxWidth: 240 }}>
    <div className="control-grid" style={{ gridTemplateColumns: "minmax(0, 1fr)" }}>
    <ControlTile control={control} plugins={snapshots} variant="phone" semantics="remote" volume={50} disabled={disabled} busy={busy}
      onPrimary={() => setTarget(50)} onVolumeCommit={(value) => {
        setTarget(value);
        if (boolean) setPlugins({ mixer: { ...plugins.mixer, state: { powered: value === 1 } } });
      }} />
    </div>
    <p className="field-note">Local demo only. {target === null ? "No target sent." : `Last target: ${target}`}</p>
  </div>;
}
export const AllPresentations: Story = { render: () => <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 16, maxWidth: 1000 }}>
  {(["button", "slider", "dial", "toggle-switch", "toggle-button"] as const).map(presentation => <PresentationExample key={presentation} presentation={presentation} />)}
</div> };
export const Button: Story = { render: () => <PresentationExample presentation="button" /> };
export const Slider: Story = { render: () => <PresentationExample presentation="slider" /> };
export const Dial: Story = { render: () => <PresentationExample presentation="dial" /> };
export const MacintoshDialSpacing: Story = {
  render: () => <div style={{ display: "grid", gap: 24, maxWidth: 400 }}>
    {(["editor", "phone"] as const).map(variant => <section key={variant} className="deck-section" data-appearance="macintosh">
      <div className={variant === "phone" ? "phone-grid" : "control-grid"}
        style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
        <ControlTile control={{ ...controls[3], label: "Volume", presentation: "dial" }} variant={variant} appearance="macintosh" volume={19} />
        <ControlTile control={{ id: "power", label: "Power", action: "plugin", pluginId: "mixer", pluginAction: "power", pluginArgs: { enabled: false } }}
          plugins={presentationPlugins} variant={variant} appearance="macintosh" volume={50} />
      </div>
    </section>)}
  </div>,
  play: async ({ canvasElement }) => {
    await document.fonts.ready;
    for (const tile of canvasElement.querySelectorAll('[data-presentation="dial"]')) {
      const bounds = tile.getBoundingClientRect();
      const neighbor = tile.nextElementSibling!.getBoundingClientRect();
      expect(neighbor.top).toBe(bounds.top);
      expect(neighbor.width).toBeCloseTo(bounds.width, 0);
      const heading = tile.querySelector(".tile-primary")!.getBoundingClientRect();
      const dial = tile.querySelector(".dial-face")!.getBoundingClientRect();
      const topSpace = heading.top - bounds.top;
      const bottomSpace = bounds.bottom - dial.bottom;
      expect(Math.abs(topSpace - bottomSpace)).toBeLessThan(1);
      expect(topSpace).toBeGreaterThan(8);
      expect(dial.top - heading.bottom).toBeGreaterThanOrEqual(8);
      expect(dial.height).toBeGreaterThanOrEqual(44);
    }
    for (const button of canvasElement.querySelectorAll('[data-presentation="button"] .tile-primary')) {
      expect(getComputedStyle(button).display).toBe("flex");
      expect(getComputedStyle(button).flexDirection).toBe("column");
      expect(getComputedStyle(button).padding).toBe("12px 8px");
    }
  },
};
function ResponsiveDials() {
  const [appearance, setAppearance] = useState<"macintosh" | "dark">("macintosh");
  const [changes, setChanges] = useState(0);
  const [commits, setCommits] = useState(0);
  return <div>
    <button onClick={() => setAppearance(value => value === "macintosh" ? "dark" : "macintosh")}>Switch dial theme</button>
    <output data-testid="dial-events">{changes}:{commits}</output>
    {(["editor", "phone"] as const).map(variant => <section key={variant}
      className={variant === "editor" ? "deck-section" : "phone-section"} data-appearance={appearance}>
      <div className={variant === "editor" ? "control-grid" : "phone-grid"} data-testid={`${variant}-auto-grid`}
        style={{ width: variant === "editor" ? 800 : 400, "--grid-columns": variant === "editor" ? 4 : 2,
          gridTemplateColumns: `repeat(${variant === "editor" ? 4 : 2}, minmax(0, 1fr))` } as CSSProperties}>
        {([undefined, 1, 2, 4] as const).map((columnSpan, index) => <ControlTile key={index}
          control={{ id: `${variant}-${index}`, action: "volume", label: `Volume ${index}`, volume: 100, presentation: "dial", ...(columnSpan ? { columnSpan } : {}) }}
          variant={variant} appearance={appearance} semantics="remote" volume={100}
          onVolumeChange={() => setChanges(value => value + 1)} onVolumeCommit={() => setCommits(value => value + 1)} />)}
        <ControlTile control={{ id: `${variant}-blocked`, action: "volume", label: "Blocked", volume: 100, presentation: "dial" }}
          variant={variant} appearance={appearance} semantics="remote" volume={100} disabled transientDisabled
          onVolumeChange={() => setChanges(value => value + 1)} onVolumeCommit={() => setCommits(value => value + 1)} />
      </div>
    </section>)}
  </div>;
}

export const ResponsiveAutoDials: Story = {
  render: () => <ResponsiveDials />,
  play: async ({ canvasElement }) => {
    await document.fonts.ready;
    const events = canvasElement.querySelector('[data-testid="dial-events"]')!;
    const grids = [...canvasElement.querySelectorAll<HTMLElement>('[data-testid$="auto-grid"]')];
    for (const grid of grids) {
      const editor = grid.classList.contains("control-grid");
      const tiles = [...grid.querySelectorAll<HTMLElement>("article")];
      const span = (index: number) => Number(getComputedStyle(tiles[index]).getPropertyValue("--column-span"));
      const originalOrder = tiles.map(tile => tile.dataset.controlId);
      for (const [width, expected] of [[editor ? 400 : 240, 2], [editor ? 800 : 400, 1], [editor ? 400 : 240, 2], [editor ? 566 : 276, 1]]) {
        grid.style.width = `${width}px`;
        await waitFor(() => expect(span(0)).toBe(expected));
        expect(span(1)).toBe(1);
        expect(span(2)).toBe(2);
        expect(span(3)).toBe(4);
        expect([...grid.children].map(tile => (tile as HTMLElement).dataset.controlId)).toEqual(originalOrder);
        expect(events.textContent).toBe("0:0");
      }
      const tile = tiles[0].getBoundingClientRect();
      const face = tiles[0].querySelector(".dial-face")!.getBoundingClientRect();
      const readout = tiles[0].querySelector(".volume-readout")!.getBoundingClientRect();
      expect(tile.width).toBe(134);
      expect(face.width).toBe(48);
      expect(readout.left - face.right).toBeGreaterThanOrEqual(12);
      expect(face.left - tile.left).toBeGreaterThanOrEqual(13);
      expect(tile.right - readout.right).toBeGreaterThanOrEqual(13);
      expect(tiles[0].scrollWidth).toBeLessThanOrEqual(tiles[0].clientWidth);
      expect(tiles[4].querySelector('[role="slider"]')).toHaveAttribute("aria-disabled", "true");
    }
    for (const grid of grids) grid.style.width = grid.classList.contains("control-grid") ? "558px" : "274px";
    await waitFor(() => { for (const grid of grids) expect(getComputedStyle(grid.firstElementChild!).getPropertyValue("--column-span")).toBe("2"); });
    await userEvent.click(canvasElement.querySelector("button")!);
    await waitFor(() => { for (const grid of grids) expect(getComputedStyle(grid.firstElementChild!).getPropertyValue("--column-span")).toBe("1"); });
    await userEvent.click(canvasElement.querySelector("button")!);
    for (const grid of grids) grid.style.width = grid.classList.contains("control-grid") ? "566px" : "278px";
    await waitFor(() => { for (const grid of grids) expect(getComputedStyle(grid.firstElementChild!).getPropertyValue("--column-span")).toBe("1"); });
    // Resizing cancels an unfinished gesture, rather than committing a stale target on release.
    const dial = grids[0].querySelector<HTMLElement>('[role="slider"]')!;
    dial.focus();
    await userEvent.keyboard("{ArrowDown>}");
    expect(events.textContent).toBe("1:0");
    grids[0].style.width = "400px";
    await waitFor(() => expect(getComputedStyle(grids[0].firstElementChild!).getPropertyValue("--column-span")).toBe("2"));
    await userEvent.keyboard("{/ArrowDown}");
    expect(events.textContent).toBe("1:0");
    const blocked = grids[1].querySelector<HTMLElement>('[aria-label="Blocked"][role="slider"]')!;
    blocked.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(events.textContent).toBe("1:0");
  },
};

export const ToggleSwitch: Story = { render: () => <PresentationExample presentation="toggle-switch" /> };
export const ToggleButton: Story = { render: () => <PresentationExample presentation="toggle-button" /> };
export const PresentationStates: Story = { render: () => <div style={{ display: "flex", flexWrap: "wrap", gap: 24 }}>
  <PresentationExample presentation="slider" busy />
  <PresentationExample presentation="dial" disabled />
  <PresentationExample presentation="toggle-switch" unknown />
  <PresentationExample presentation="toggle-button" disabled />
</div> };
export const BriefCommandGating: Story = {
  render: () => <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 12, maxWidth: 700 }}>
    {([controls[0], { ...controls[3], id: "blocked-slider", presentation: "slider" }, { ...controls[3], presentation: "dial" },
      { id: "power", action: "plugin", label: "Power", pluginId: "mixer", pluginAction: "power", pluginArgs: { enabled: false }, presentation: "toggle-switch" },
    ] as Control[]).map(control => <ControlTile key={control.id} control={control} plugins={presentationPlugins}
      variant="phone" semantics="remote" volume={50} disabled transientDisabled />)}
    <ControlTile control={{ id: "unknown-power", action: "plugin", label: "Unknown power", pluginId: "mixer", pluginAction: "power", pluginArgs: { enabled: false }, presentation: "toggle-switch" }}
      plugins={{ mixer: { ...presentationPlugins.mixer, state: {} } }} variant="phone" semantics="remote" volume={50} disabled transientDisabled />
  </div>,
  play: async ({ canvasElement }) => {
    await waitFor(() => {
      for (const tile of canvasElement.querySelectorAll(".control-tile")) expect(getComputedStyle(tile).opacity).toBe("1");
    });
    expect(canvasElement.querySelector<HTMLButtonElement>("button.tile-primary")!.disabled).toBe(true);
    const slider = canvasElement.querySelector<HTMLInputElement>('input[type="range"]:not([hidden])')!;
    expect(slider.disabled).toBe(true);
    expect(getComputedStyle(slider).opacity).toBe("1");
    const dial = canvasElement.querySelector<HTMLElement>(".dial-face")!;
    expect(dial.getAttribute("aria-disabled")).toBe("true");
    expect(getComputedStyle(dial).opacity).toBe("1");
    const toggle = canvasElement.querySelector<HTMLButtonElement>(".tile-toggle")!;
    expect(toggle.disabled).toBe(true);
    expect(getComputedStyle(toggle).opacity).toBe("1");
    const unknown = canvasElement.querySelector<HTMLButtonElement>(".control-tile:last-child .tile-toggle")!;
    expect(unknown.disabled).toBe(true);
    expect(unknown.textContent).toContain("State unknown");
    expect(getComputedStyle(unknown).opacity).toBe("0.55");
  },
};
export const NarrowVolume: Story = { render: () => <div style={{ width: 240, maxWidth: "100%" }}><TileExample control={controls[3]} /></div> };

// Glass CSS must follow the profile's axis, not the theme: a supplied horizontal profile keeps the shared slider.
export const GlassSliderAxis: Story = {
  render: () => {
    const [volume, setVolume] = useState(50);
    const grid = { gridTemplateColumns: "minmax(0, 1fr)", gridAutoRows: "96px" };
    return <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 16, maxWidth: 420 }}>
      {([["glass-horizontal", presentationProfiles.dark], ["glass-vertical", undefined]] as const).map(([id, profile]) =>
        <section key={id} className="phone-section" data-appearance="glass">
          <div className="phone-grid" style={grid}>
            <ControlTile control={{ ...controls[3], id, presentation: "slider" }} appearance="glass" presentationProfile={profile}
              variant="phone" volume={volume} onVolumeChange={setVolume} />
          </div>
        </section>)}
    </div>;
  },
  play: async ({ canvasElement }) => {
    await document.fonts.ready;
    const [horizontal, vertical] = canvasElement.querySelectorAll<HTMLElement>(".control-tile");
    const horizontalInput = horizontal.querySelector<HTMLInputElement>('input[type="range"]')!;
    const verticalInput = vertical.querySelector<HTMLInputElement>('input[type="range"]')!;
    expect(horizontal.dataset.sliderAxis).toBe("horizontal");
    expect(vertical.dataset.sliderAxis).toBe("vertical");
    expect(horizontalInput.getAttribute("aria-orientation")).toBeNull();
    expect(verticalInput.getAttribute("aria-orientation")).toBe("vertical");
    // Shared horizontal layout, not the Glass vertical pill track.
    expect(getComputedStyle(horizontalInput).writingMode).toBe("horizontal-tb");
    expect(getComputedStyle(verticalInput).writingMode).toBe("vertical-lr");
    expect(getComputedStyle(horizontal.querySelector(".tile-volume")!).position).toBe("static");
    expect(getComputedStyle(vertical.querySelector(".tile-volume")!).position).toBe("absolute");
    expect(getComputedStyle(horizontal).borderTopLeftRadius).not.toBe("999px");
    expect(getComputedStyle(vertical).borderTopLeftRadius).toBe("999px");
    const horizontalBox = horizontalInput.getBoundingClientRect();
    const verticalBox = verticalInput.getBoundingClientRect();
    expect(horizontalBox.width).toBeGreaterThan(horizontalBox.height);
    expect(verticalBox.height).toBeGreaterThan(verticalBox.width);
  },
};
