import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import { DeckShowcase } from "./DeckShowcase";

const meta = {
  title: "Landing/Functional showcase",
  component: DeckShowcase,
  parameters: { layout: "fullscreen" },
  decorators: [(Story) => <div className="lp-page"><div className="lp-shell"><Story /></div></div>],
} satisfies Meta<typeof DeckShowcase>;
export default meta;
type Story = StoryObj<typeof meta>;

export const InAction: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Pause demo" }));
    await expect(canvas.getByRole("button", { name: "Play demo" })).toHaveAttribute("aria-pressed", "false");
    const deck = within(canvas.getByRole("group", { name: "Interactive mini deck" }));
    await userEvent.click(deck.getByRole("button", { name: /^Press Camera/ }));
    await expect(within(canvas.getByRole("region", { name: "Scene preview" })).getByText("Desktop", { selector: "strong" })).toBeVisible();
    await userEvent.click(deck.getByRole("button", { name: /^Press Mic live/ }));
    await expect(canvas.getByText("Microphone muted")).toBeVisible();
    await userEvent.click(deck.getByRole("button", { name: /^Press Next track/ }));
    await expect(canvas.getByText("Lo-Fi Loop 04", { selector: "strong" })).toBeVisible();
    await userEvent.click(deck.getByRole("button", { name: /^Press Play/ }));
    await expect(canvas.getByText("Paused · Demo playlist")).toBeVisible();
    const slider = deck.getByRole("slider");
    await fireEvent.change(slider, { target: { value: "41" } });
    await expect(canvas.getByRole("meter")).toHaveAttribute("value", "41");
    await expect(canvas.getByRole("button", { name: "Light" })).toBeVisible();
    await expect(canvas.getByRole("button", { name: "Rose accent" })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Light" }));
    await expect(canvasElement.querySelector(".lp-showcase-preview")).toHaveAttribute("data-appearance", "light");
    await userEvent.click(canvas.getByRole("button", { name: "Rose accent" }));
    await expect(canvas.getByRole("button", { name: "Rose accent" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(canvas.getByRole("button", { name: "Play demo" }));
    await expect(canvas.getByRole("button", { name: "Pause demo" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(deck.getByRole("button", { name: /^Press Mic muted/ }));
    await expect(canvas.getByRole("button", { name: "Play demo" })).toBeVisible();
  },
};
export const GuidedTour: Story = {
  play: async ({ canvasElement }) => {
    canvasElement.querySelector(".lp-showcase")?.scrollIntoView();
    const canvas = within(canvasElement);
    await waitFor(() => expect(within(canvas.getByRole("region", { name: "Scene preview" })).getByText("Desktop", { selector: "strong" })).toBeVisible(), { timeout: 4000 });
    await userEvent.click(canvas.getByRole("button", { name: "Pause demo" }));
    await userEvent.click(canvas.getByRole("button", { name: "Replay" }));
    await expect(within(canvas.getByRole("region", { name: "Scene preview" })).getByText("Camera", { selector: "strong" })).toBeVisible();
  },
};
export const Light: Story = { args: { initialTheme: "light" } };
export const Glass: Story = {
  args: { initialTheme: "glass" },
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(canvas.getByRole("button", { name: "Pause demo" }));
    await expect(canvas.getByRole("group", { name: "Simulated computer" })).toBeVisible();
    const deck = within(canvas.getByRole("group", { name: "Interactive mini deck" }));
    const slider = deck.getByRole("slider");
    await expect(slider).toHaveAttribute("aria-orientation", "vertical");
    const bounds = slider.getBoundingClientRect();
    await expect(bounds.height).toBeGreaterThan(bounds.width);
    const micTile = deck.getByRole("button", { name: /^Press Mic/ }).closest("article")!;
    const micBounds = micTile.getBoundingClientRect();
    await expect(Math.abs(micBounds.width - micBounds.height)).toBeLessThanOrEqual(2);
    await expect(micBounds.width).toBeGreaterThanOrEqual(44);
    const playBounds = deck.getByRole("button", { name: /^Press Play/ }).getBoundingClientRect();
    await expect(playBounds.width).toBeLessThanOrEqual(320);
    await expect(bounds.y).toBeLessThan(playBounds.y);
  },
};
export const Macintosh: Story = { args: { initialTheme: "macintosh" } };
export const Narrow: Story = { decorators: [(Story) => <div style={{ width: 320, maxWidth: "100%" }}><Story /></div>] };
