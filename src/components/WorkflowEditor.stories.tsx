import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { WorkflowEditor } from "./WorkflowEditor";
import { createDefaultDeck } from "../lib/deck";
import { addWorkflow, addWorkflowStep } from "../lib/workflow";
import type { ObsConsole } from "../lib/useObsConsole";
import type { SystemConsole } from "../lib/useSystemConsole";
import type { PluginConsole } from "../lib/usePluginConsole";

const obs = { native: false, status: "disconnected", scenes: [] } as unknown as ObsConsole;
const system = { native: false } as SystemConsole;
const plugin = { native: false, snapshots: {}, busy: {}, errors: {} } as unknown as PluginConsole;
function Example({ width = 340, disabled = false }: { width?: number; disabled?: boolean }) {
  const [deck, setDeck] = useState(() => {
    const added = addWorkflow(createDefaultDeck())!;
    return addWorkflowStep(addWorkflowStep(added.deck, added.workflow.id, "obs-scene", { scene: "Live" }), added.workflow.id, "volume", { volume: 70 });
  });
  const [assigned, setAssigned] = useState("");
  return <div style={{ width, maxWidth: "100%" }} data-assigned={assigned}>
    <WorkflowEditor deck={deck} disabled={disabled} obs={obs} system={system} plugin={plugin} onChange={setDeck} onAddButton={workflow => setAssigned(workflow.name)} />
  </div>;
}
const meta = { title: "Editor/Workflows", component: Example } satisfies Meta<typeof Example>;
export default meta;
type Story = StoryObj<typeof meta>;
export const LinearActions: Story = { play: async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  const list = canvas.getByRole("list", { name: "Workflow actions" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  await userEvent.click(canvas.getByRole("button", { name: "Move step 2 up" }));
  expect(within(list).getAllByRole("listitem")[0]).toHaveTextContent("Volume");
  const handle = canvas.getByRole("button", { name: "Reorder step 1: Volume" });
  handle.focus();
  await userEvent.keyboard("{Alt>}{ArrowDown}{/Alt}");
  expect(within(list).getAllByRole("listitem")[1]).toHaveTextContent("Volume");
  await userEvent.click(within(list).getByRole("button", { name: /^2.*Volume/ }));
  expect(canvas.getByLabelText("Default volume")).toHaveValue(70);
  expect(canvas.queryByRole("button", { name: "Apply 70%" })).not.toBeInTheDocument();
  expect(canvas.queryByRole("button", { name: "Preview press" })).not.toBeInTheDocument();
  await userEvent.click(canvas.getByRole("button", { name: "Add button" }));
  expect(canvasElement.querySelector("[data-assigned]")).toHaveAttribute("data-assigned", "New workflow");
  expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth + 1);
} };
export const AddAndConfigure: Story = { play: async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByRole("button", { name: "New workflow" }));
  const name = canvas.getByLabelText("Name");
  await userEvent.clear(name); await userEvent.type(name, "é".repeat(65)); await userEvent.tab();
  expect(canvas.getByRole("alert")).toHaveTextContent("at most 128 bytes");
  expect(name).toHaveValue("New workflow");
  await userEvent.clear(name); await userEvent.type(name, "Start streaming"); await userEvent.tab();
  expect(canvas.queryByRole("alert")).not.toBeInTheDocument();
  await userEvent.click(canvas.getByRole("button", { name: "Add action" }));
  const dialog = within(canvas.getByRole("dialog", { name: "Add an action" }));
  await userEvent.click(dialog.getByRole("button", { name: "Add OBS scene to Start streaming" }));
  expect(canvas.getByLabelText("Scene")).toHaveValue("Scene 1");
  await userEvent.clear(canvas.getByLabelText("Scene")); await userEvent.type(canvas.getByLabelText("Scene"), "Live"); await userEvent.tab();
  expect(canvas.getByRole("list", { name: "Workflow actions" })).toHaveTextContent("Live");
  await userEvent.click(canvas.getByRole("button", { name: "Remove Live" }));
  expect(within(canvas.getByRole("list", { name: "Workflow actions" })).queryAllByRole("listitem")).toHaveLength(0);
} };
export const Narrow: Story = { args: { width: 260 }, play: async ({ canvasElement }) => {
  expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth + 1);
} };
export const Running: Story = { args: { disabled: true }, play: async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  expect(canvas.getByRole("button", { name: "New workflow" })).toBeDisabled();
  expect(canvas.getByRole("button", { name: "Add action" })).toBeDisabled();
  expect(canvas.getByRole("button", { name: "Move step 2 up" })).toBeDisabled();
} };
