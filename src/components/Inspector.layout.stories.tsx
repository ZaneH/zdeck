import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { Inspector } from "./Inspector";
import { patchControl } from "../lib/deck";
import type { Control } from "../lib/types";
import type { ObsConsole } from "../lib/useObsConsole";
import type { SystemConsole } from "../lib/useSystemConsole";
import type { PluginConsole } from "../lib/usePluginConsole";

function LayoutExample() {
  const [control, setControl] = useState<Control>({ id: "dial", action: "volume", label: "Volume", volume: 100, presentation: "dial", columnSpan: 2 });
  return <div style={{ width: 320 }} data-saved-control={JSON.stringify(control)}>
    <Inspector control={control} pageName="Stream" previewVolume={100}
      obs={{ native: false, status: "disconnected", scenes: [] } as unknown as ObsConsole}
      system={{ native: false } as SystemConsole} plugin={{ snapshots: {} } as PluginConsole}
      onPatch={patch => setControl(current => patchControl(current, patch))}
      onRemove={() => {}} onPreviewPress={() => {}} onPreviewVolume={() => {}} />
  </div>;
}
const meta = { title: "Controls/Inspector layout", component: LayoutExample } satisfies Meta<typeof LayoutExample>;
export default meta;
type Story = StoryObj<typeof meta>;

export const AutoWidth: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const saved = () => JSON.parse(canvasElement.querySelector('[data-saved-control]')!.getAttribute('data-saved-control')!);
    const width = canvas.getByRole("button", { name: "Width: 2" });
    const height = canvas.getByRole("button", { name: "Height: 1" });
    expect(width).toBeVisible();
    expect(height.getBoundingClientRect().top).toBe(width.getBoundingClientRect().top);
    expect(height.getBoundingClientRect().height).toBe(width.getBoundingClientRect().height);
    for (const value of ["Auto", "1", "2", "3", "4", "Auto"]) {
      await userEvent.click(canvas.getByRole("button", { name: /^Width:/ }));
      const options = canvas.getAllByRole("menuitemradio");
      expect(options.map(option => option.textContent?.replace("✓", ""))).toEqual(["Auto", "1", "2", "3", "4"]);
      await userEvent.click(canvas.getByRole("menuitemradio", { name: value }));
      expect(canvas.getByRole("button", { name: `Width: ${value}` })).toHaveFocus();
      if (value === "Auto") expect(saved()).not.toHaveProperty("columnSpan");
      else expect(saved().columnSpan).toBe(Number(value));
    }
    for (const value of ["24", "1"]) {
      await userEvent.click(canvas.getByRole("button", { name: /^Height:/ }));
      await userEvent.click(canvas.getByRole("menuitemradio", { name: value }));
      expect(saved().rowSpan).toBe(Number(value));
      expect(saved()).not.toHaveProperty("columnSpan");
      expect(canvas.getByRole("button", { name: `Height: ${value}` })).toHaveFocus();
    }
  },
};
