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
    const explore = canvas.getByRole("link", { name: "Try it" });
    await expect(explore).toHaveAttribute("href", "#explore");
    await expect(canvas.getAllByRole("group", { name: "Interactive mini deck" })).toHaveLength(1);
    const illustration = canvas.getByRole("img", { name: /Example zDeck layout/ });
    await expect(within(illustration).queryByRole("button")).toBeNull();
    await userEvent.click(explore);
    await expect(canvasElement.querySelector("#explore")).toHaveFocus();
  },
};

export const ReleaseAndLinks: Story = {
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const navigation = within(canvas.getByRole("navigation", { name: "Links" }));
    await expect(navigation.getByRole("link", { name: "GitHub" })).toHaveAttribute("href", "https://github.com/ZaneH/zdeck");
    await expect(navigation.getByRole("link", { name: "Registry" })).toHaveAttribute("href", "https://zreg.zaaane.com");
    await expect(canvas.getByRole("link", { name: "View on GitHub" })).toHaveAttribute("href", "https://github.com/ZaneH/zdeck");
    await expect(canvas.getByText("In development")).toBeVisible();
    await expect(canvas.queryByRole("button", { name: /Download/ })).toBeNull();
    await expect(canvas.queryByRole("tablist", { name: "Operating system" })).toBeNull();
    await expect(canvas.queryByText(/junk drawer/)).toBeNull();
    await userEvent.click(canvas.getByRole("button", { name: "Build a plugin" }));
    await expect(canvas.getByRole("heading", { name: "Make your own shortcut." })).toBeVisible();
    await userEvent.click(canvas.getByRole("link", { name: "Try it" }));
    await expect(canvasElement.querySelector("#explore")).toHaveFocus();
    await expect(canvas.getByRole("heading", { name: "Make your own shortcut." })).toBeVisible();
    await userEvent.click(canvas.getByRole("button", { name: "Try it" }));
    await expect(canvas.getByRole("heading", { name: "See what a tap can do." })).toBeVisible();
    await userEvent.click(canvas.getByRole("link", { name: "Plugin SDK" }));
    await expect(canvas.getByRole("heading", { name: "Make your own shortcut." })).toBeVisible();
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
