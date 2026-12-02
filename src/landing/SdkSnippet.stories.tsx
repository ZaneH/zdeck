import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect } from "storybook/test";
import { SDK_SNIPPET_RAW, SdkSnippet } from "./SdkSnippet";

const meta = {
  title: "Landing/Plugin SDK snippet",
  component: SdkSnippet,
  parameters: { layout: "padded" },
  play: async ({ canvasElement }) => {
    const code = canvasElement.querySelector("code")!;
    const keyword = code.querySelector<HTMLElement>(".hljs-keyword")!;
    const string = code.querySelector<HTMLElement>(".hljs-string")!;
    await expect(code.textContent).toBe(SDK_SNIPPET_RAW);
    await expect(keyword).toHaveTextContent("import");
    await expect(getComputedStyle(keyword).color).not.toBe(getComputedStyle(code).color);
    await expect(getComputedStyle(string).color).not.toBe(getComputedStyle(keyword).color);
  },
} satisfies Meta<typeof SdkSnippet>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <div style={{ maxWidth: 480 }}>
      <SdkSnippet />
    </div>
  ),
};

export const Light: Story = {
  ...Default,
  decorators: [(Story) => <div data-theme="light"><Story /></div>],
};
