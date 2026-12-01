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
  const volumeCard = within(list).getAllByRole("listitem")[1];
  const volumeHeader = within(volumeCard).getByRole("button", { expanded: false });
  await userEvent.click(volumeHeader);
  expect(volumeHeader).toHaveAttribute("aria-expanded", "true");
  const volumeInput = within(volumeCard).getByLabelText("Default volume");
  expect(volumeInput).toHaveValue(70);
  await userEvent.clear(volumeInput); await userEvent.type(volumeInput, "45"); await userEvent.tab();
  expect(canvas.queryByRole("button", { name: /^Apply/ })).not.toBeInTheDocument();
  expect(canvas.queryByRole("button", { name: "Preview press" })).not.toBeInTheDocument();
  const sceneCard = within(list).getAllByRole("listitem")[0];
  await userEvent.click(within(sceneCard).getByRole("button", { expanded: false }));
  expect(within(sceneCard).getByLabelText("Scene")).toHaveValue("Live");
  expect(within(volumeCard).queryByLabelText("Default volume")).not.toBeInTheDocument();
  await userEvent.click(canvas.getByRole("button", { name: "Move step 1 down" }));
  expect(within(list).getAllByRole("listitem")[1]).toBe(sceneCard);
  expect(within(sceneCard).getByLabelText("Scene")).toHaveValue("Live");
  await userEvent.click(volumeHeader);
  expect(within(volumeCard).getByLabelText("Default volume")).toHaveValue(45);
  await userEvent.click(volumeHeader);
  expect(within(volumeCard).queryByLabelText("Default volume")).not.toBeInTheDocument();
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
  const card = within(canvas.getByRole("list", { name: "Workflow actions" })).getByRole("listitem");
  expect(within(card).getByLabelText("Scene")).toHaveValue("Scene 1");
  await userEvent.clear(canvas.getByLabelText("Scene")); await userEvent.type(canvas.getByLabelText("Scene"), "Live"); await userEvent.tab();
  expect(canvas.getByRole("list", { name: "Workflow actions" })).toHaveTextContent("Live");
  await userEvent.click(canvas.getByRole("button", { name: "Remove Live" }));
  expect(within(canvas.getByRole("list", { name: "Workflow actions" })).queryAllByRole("listitem")).toHaveLength(0);
} };
export const ChangeAction: Story = { play: async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByRole("button", { name: /^2.*Volume/ }));
  const card = canvas.getByLabelText("Default volume").closest("li")!;
  const trigger = within(card).getByRole("button", { name: "Action" });
  trigger.focus(); await userEvent.keyboard("{Enter}");
  const dialog = within(canvas.getByRole("dialog", { name: "Choose an action" }));
  expect(dialog.getByRole("searchbox", { name: "Search actions" })).toHaveFocus();
  expect(dialog.queryByRole("button", { name: "Workflows" })).not.toBeInTheDocument();
  await userEvent.click(dialog.getByRole("button", { name: "System" }));
  expect(dialog.queryByRole("button", { name: "Choose OBS scene" })).not.toBeInTheDocument();
  await userEvent.type(dialog.getByRole("searchbox"), "mic");
  await userEvent.click(dialog.getByRole("button", { name: "Choose Microphone mute" }));
  expect(canvas.queryByRole("dialog")).not.toBeInTheDocument();
  expect(trigger).toHaveFocus();
  expect(within(card).getByRole("button", { name: /^2.*Mic mute/ })).toBeVisible();
  expect(within(card).queryByLabelText("Default volume")).not.toBeInTheDocument();
  await userEvent.click(trigger);
  const reopened = within(canvas.getByRole("dialog", { name: "Choose an action" }));
  expect(reopened.getByRole("searchbox")).toHaveValue("");
  expect(reopened.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
  await userEvent.click(reopened.getByRole("button", { name: "Close action picker" }));
  expect(trigger).toHaveFocus();
  expect(within(card).getByRole("button", { name: /^2.*Mic mute/ })).toBeVisible();
} };
export const Narrow: Story = { args: { width: 260 }, play: async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByRole("button", { name: /^2.*Volume/ }));
  expect(canvas.getByLabelText("Default volume")).toBeVisible();
  expect(canvasElement.scrollWidth).toBeLessThanOrEqual(canvasElement.clientWidth + 1);
} };
export const Running: Story = { args: { disabled: true }, play: async ({ canvasElement }) => {
  const canvas = within(canvasElement);
  expect(canvas.getByRole("button", { name: "New workflow" })).toBeDisabled();
  expect(canvas.getByRole("button", { name: "Add action" })).toBeDisabled();
  expect(canvas.getByRole("button", { name: "Move step 2 up" })).toBeDisabled();
  await userEvent.click(canvas.getByRole("button", { name: /^2.*Volume/ }));
  expect(canvas.getByLabelText("Default volume")).toBeDisabled();
} };
