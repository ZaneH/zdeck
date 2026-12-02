import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { ACCENTS } from "../lib/types";
import { LandingPage } from "./LandingPage";

const meta = {
  title: "Landing/One-pager",
  component: LandingPage,
  parameters: { layout: "fullscreen" },
  args: { initialAccent: ACCENTS[0].value, initialTab: "deck" },
} satisfies Meta<typeof LandingPage>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const explore = canvas.getByRole("link", { name: "Explore the deck" });
    await expect(explore).toHaveAttribute("href", "#explore");
    await userEvent.click(explore);
    await expect(canvasElement.querySelector("#explore")).toHaveFocus();
  },
};

export const ReleaseAndLinks: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const navigation = within(canvas.getByRole("navigation", { name: "Links" }));
    await expect(navigation.getByRole("link", { name: "GitHub" })).toHaveAttribute("href", "https://github.com/ZaneH/zdeck");
    await expect(navigation.getByRole("link", { name: "Download zDeck — coming soon" })).toHaveAttribute("href", "#download");
    for (const button of canvas.getAllByRole("button", { name: "Download zDeck Soon" })) await expect(button).toBeDisabled();
    await expect(canvas.getByRole("heading", { name: /Remember that phone in the junk drawer/ })).toBeVisible();
    await expect(navigation.getByRole("link", { name: "Plugin SDK" })).toHaveAttribute("href", "#docs");
    await expect(canvas.getByRole("link", { name: "See it in action" })).toHaveAttribute("href", "#explore");
    await userEvent.click(canvas.getByRole("button", { name: "Build a plugin" }));
    await expect(canvas.getByRole("heading", { name: "Make your own shortcut." })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "In action" }));
    await expect(canvas.getByRole("heading", { name: "See what a tap can do." })).toBeVisible();
  },
};

export const PluginSdkOpen: Story = {
  args: { initialTab: "sdk" },
};

export const Mobile: Story = {
  render: (args) => (
    <div style={{ maxWidth: 390, margin: "0 auto", border: "1px solid var(--border)" }}>
      <LandingPage {...args} />
    </div>
  ),
};
