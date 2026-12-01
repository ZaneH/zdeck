import { describe, expect, it } from "vitest";
import { addControl, createDefaultDeck, isDeck, normalizeDeck } from "../src/lib/deck";
import { addWorkflow, addWorkflowStep, workflowControlLocations, workflowReferences, moveWorkflowStep, patchWorkflowStep, removeWorkflow, removeWorkflowStep, renameWorkflow } from "../src/lib/workflow";
import { loadDeck, saveDeck } from "../src/lib/persistence";

function example() {
  const added = addWorkflow(createDefaultDeck())!;
  const id = added.workflow.id;
  let deck = renameWorkflow(added.deck, id, "Start streaming");
  deck = addWorkflowStep(deck, id, "obs-scene", { scene: "Live" });
  deck = addWorkflowStep(deck, id, "plugin", { pluginId: "lights", pluginAction: "set", pluginArgs: { on: true } });
  return { deck, id };
}

describe("first-party workflow definitions", () => {
  it("edits and reorders blocks without changing identities or unrelated actions", () => {
    const { deck, id } = example();
    const [scene, light] = deck.workflows![0].steps;
    const moved = moveWorkflowStep(deck, id, light.id, -1);
    expect(moved.workflows![0].steps).toEqual([light, scene]);
    expect(moved.pages).toBe(deck.pages);
    const patched = patchWorkflowStep(moved, id, scene.id, { scene: "Starting soon" });
    expect(patched.workflows![0].steps[1]).toMatchObject({ id: scene.id, scene: "Starting soon", label: "Starting soon" });
    expect(removeWorkflowStep(patched, id, light.id).workflows![0].steps).toHaveLength(1);
    expect(moveWorkflowStep(deck, id, scene.id, -1)).toBe(deck);
    expect(addWorkflowStep(deck, id, "workflow", { workflowId: id })).toBe(deck);
    expect(patchWorkflowStep(deck, id, scene.id, { presentation: "slider" })).toBe(deck);
  });

  it("round trips workflows and reusable button references through a restart", () => {
    const { deck, id } = example();
    const bound = addControl(deck, deck.activePageId, "workflow", { workflowId: id, label: "Start" })!.deck;
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
    expect(saveDeck(storage, bound, [])).toBe(true);
    expect(loadDeck(storage).deck).toEqual(bound);
    expect(removeWorkflow(bound, id)).toBe(bound);
    expect(removeWorkflow(deck, id).workflows).toEqual([]);
  });

  it("locates only matching controls across pages and sections", () => {
    const { deck, id } = example();
    expect(workflowControlLocations(deck, id)).toEqual([]);
    let bound = deck;
    for (const page of deck.pages.slice(0, 2)) {
      bound = addControl(bound, page.id, "workflow", { workflowId: id, label: "Run" })!.deck;
    }
    const locations = workflowControlLocations(bound, id);
    expect(locations).toHaveLength(2);
    expect(workflowReferences(bound, id)).toBe(2);
    expect(locations.map(({ page, section, control }) => [page.id, section.id, control.label])).toEqual(
      bound.pages.slice(0, 2).map(page => [page.id, page.sections[0].id, "Run"]),
    );
    expect(workflowControlLocations(bound, "missing")).toEqual([]);
    expect(removeWorkflow(bound, id)).toBe(bound);
  });

  it("migrates v4 in memory only, retaining single-action controls", () => {
    const legacy = { ...createDefaultDeck(), version: 4 };
    const bytes = JSON.stringify(legacy);
    const migrated = normalizeDeck(legacy)!;
    expect(migrated.version).toBe(5);
    expect(migrated.pages).toEqual(legacy.pages);
    expect(JSON.stringify(legacy)).toBe(bytes);
    expect(normalizeDeck({ ...legacy, workflows: [] })).toBeNull();
    const control = { id: "restored", label: "Run", action: "workflow", workflowId: "missing" };
    const document = { envelopeVersion: 1, deck: legacy, trash: [{ kind: "control", id: "restored", deletedAt: 1, control,
      location: { pageId: "page_stream", pageName: "Stream", sectionId: "page_stream_section", sectionName: "Stream", index: 0 } }] };
    expect(loadDeck({ getItem: () => JSON.stringify(document), setItem: () => {} }).status).toBe("invalid");
    for (const version of [1, 2]) {
      const flat = { ...legacy, version, pages: [{ id: "page_stream", name: "Stream", controls: [control] }] };
      expect(normalizeDeck(flat)).toBeNull();
    }
  });

  it("rejects nested, malformed, duplicate, unbounded and non-action blocks", () => {
    const { deck, id } = example();
    const workflow = deck.workflows![0];
    const step = workflow.steps[0];
    for (const changes of [
      { steps: [{ id: "nested", label: "Nested", action: "workflow", workflowId: id }] },
      { steps: [{ ...step, presentation: "value" }] },
      { steps: [step, step] }, { steps: Array.from({ length: 65 }, (_, i) => ({ ...step, id: String(i) })) },
      { name: " " }, { name: "a".repeat(129) }, { extra: true }, { steps: null },
    ]) expect(isDeck({ ...deck, workflows: [{ ...workflow, ...changes }] })).toBe(false);
    expect(isDeck({ ...deck, workflows: [workflow, workflow] })).toBe(false);
    expect(isDeck({ ...deck, workflows: null })).toBe(false);
    expect(isDeck(deck)).toBe(true);
  });
});
