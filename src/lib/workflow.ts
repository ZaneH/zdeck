import { createControl, newId } from "./actions";
import { isDeck, patchControl } from "./deck";
import type { ActionKind, ControlOptions, ControlPatch, Deck, Workflow } from "./types";

export const MAX_WORKFLOWS = 64;
export const MAX_WORKFLOW_STEPS = 64;

function replaceWorkflow(deck: Deck, workflow: Workflow): Deck {
  const next = { ...deck, workflows: (deck.workflows ?? []).map(item => item.id === workflow.id ? workflow : item) };
  return isDeck(next) ? next : deck;
}

export function addWorkflow(deck: Deck): { deck: Deck; workflow: Workflow } | null {
  if ((deck.workflows?.length ?? 0) >= MAX_WORKFLOWS) return null;
  const workflow: Workflow = { id: newId("workflow"), name: "New workflow", steps: [] };
  return { deck: { ...deck, workflows: [...(deck.workflows ?? []), workflow] }, workflow };
}

export function renameWorkflow(deck: Deck, id: string, name: string): Deck {
  const workflow = deck.workflows?.find(item => item.id === id);
  return workflow ? replaceWorkflow(deck, { ...workflow, name: name.trim() }) : deck;
}

export function workflowControlLocations(deck: Deck, id: string) {
  return deck.pages.flatMap(page => page.sections.flatMap(section => section.controls
    .filter(control => control.action === "workflow" && control.workflowId === id)
    .map(control => ({ page, section, control }))));
}

export function workflowReferences(deck: Deck, id: string): number {
  return workflowControlLocations(deck, id).length;
}

export function removeWorkflow(deck: Deck, id: string): Deck {
  return workflowReferences(deck, id) ? deck : { ...deck, workflows: (deck.workflows ?? []).filter(item => item.id !== id) };
}

export function addWorkflowStep(deck: Deck, id: string, kind: ActionKind, options?: ControlOptions): Deck {
  const workflow = deck.workflows?.find(item => item.id === id);
  if (!workflow || kind === "workflow" || workflow.steps.length >= MAX_WORKFLOW_STEPS || options?.presentation === "value") return deck;
  const step = createControl(kind, { ...options, presentation: "button" });
  if (step.action === "workflow") return deck;
  return replaceWorkflow(deck, { ...workflow, steps: [...workflow.steps, { ...step, presentation: "button" }] });
}

export function patchWorkflowStep(deck: Deck, id: string, stepId: string, patch: ControlPatch): Deck {
  const workflow = deck.workflows?.find(item => item.id === id);
  if (!workflow || patch.action === "workflow" || patch.presentation && patch.presentation !== "button") return deck;
  const steps = workflow.steps.map(step => step.id === stepId ? patchControl(step, patch) : step);
  if (steps.some(step => step.action === "workflow")) return deck;
  return replaceWorkflow(deck, { ...workflow, steps: steps as Workflow["steps"] });
}

export function removeWorkflowStep(deck: Deck, id: string, stepId: string): Deck {
  const workflow = deck.workflows?.find(item => item.id === id);
  return workflow ? replaceWorkflow(deck, { ...workflow, steps: workflow.steps.filter(step => step.id !== stepId) }) : deck;
}

export function moveWorkflowStep(deck: Deck, id: string, stepId: string, delta: number): Deck {
  const workflow = deck.workflows?.find(item => item.id === id);
  if (!workflow || !Number.isInteger(delta)) return deck;
  const from = workflow.steps.findIndex(step => step.id === stepId);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= workflow.steps.length || from === to) return deck;
  const steps = [...workflow.steps];
  steps.splice(to, 0, steps.splice(from, 1)[0]);
  return replaceWorkflow(deck, { ...workflow, steps });
}
