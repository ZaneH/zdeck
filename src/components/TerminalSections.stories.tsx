import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, waitFor } from "storybook/test";
import { controlVolume } from "../lib/actions";
import { resolveSectionTheme } from "../lib/customThemes";
import { createDefaultDeck } from "../lib/deck";
import { ControlTile } from "./ControlTile";
import { SectionList } from "./SectionList";

const initial = createDefaultDeck();
const page = initial.pages[0];
const deck = { ...initial, theme: "terminal" as const, pages: [{ ...page, sections: [
  { ...page.sections[0], controls: page.sections[0].controls },
  { id: "second", name: "Section 67", controls: [
    { ...initial.pages[1].sections[0].controls[0], presentation: "dial" as const, rowSpan: 2 },
    { ...initial.pages[1].sections[0].controls[1], label: "Power", rowSpan: 2 },
  ] },
] }] };

function TerminalSections() {
  return <div className="app-shell" data-theme="dark" data-appearance="dark"
    style={{ width: 1200, maxWidth: "100%", padding: 16 }}>
    <SectionList deck={deck} page={deck.pages[0]} selectedSectionId="second" themes={[]}
      onSelect={() => {}} onAdd={() => {}} onRename={() => {}} onDuplicate={() => {}}
      onRemove={() => {}} onMove={() => {}} onTheme={() => {}} onAccent={() => {}}
      resolveTheme={section => resolveSectionTheme(deck, section, [])}
      renderControls={section => {
        const resolved = resolveSectionTheme(deck, section, []);
        return <div className="control-grid">{section.controls.map(control => <ControlTile key={control.id}
          control={control} variant="editor" appearance={resolved.appearance}
          presentationProfile={resolved.surface?.presentation} volume={controlVolume(control)} />)}</div>;
      }} />
  </div>;
}

const meta = { title: "Themes/Terminal sections", component: TerminalSections, parameters: { layout: "fullscreen" } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const PartialSecondRow: Story = {
  play: async ({ canvasElement }) => {
    const shell = canvasElement.querySelector<HTMLElement>(".app-shell")!;
    expect(getComputedStyle(shell).getPropertyValue("--bg").trim()).toBe("#18191b");
    expect(getComputedStyle(canvasElement.querySelector(".deck-section")!).getPropertyValue("--bg").trim()).toBe("#0b0f08");
    const frames = canvasElement.querySelectorAll("iframe");
    expect(frames.length).toBe(2);
    for (const frame of frames) {
      await waitFor(() => expect(frame.contentDocument?.querySelector(".control-tile")).toBeTruthy());
      expect(frame.getAttribute("sandbox")).toBe("allow-same-origin allow-scripts");
      expect(getComputedStyle(frame.contentDocument!.body).backgroundImage).toBe("none");
    }
    const second = frames[1].contentDocument!;
    expect(second.querySelectorAll(".control-tile").length).toBe(2);
    const tiles = second.querySelectorAll<HTMLElement>(".control-tile");
    expect(tiles[0].dataset.presentation).toBe("dial");
    expect(getComputedStyle(second.querySelector(".control-grid")!).gridTemplateColumns.split(" ").length).toBe(4);
    expect(tiles[0].getBoundingClientRect().top).toBe(tiles[1].getBoundingClientRect().top);
    expect(tiles[1].getBoundingClientRect().right).toBeLessThan(second.querySelector(".control-grid")!.getBoundingClientRect().right);
  },
};
