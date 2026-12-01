import { useRef, useState } from "react";
import "./workflows.css";
import { GripVertical, Plus, ArrowUp, ArrowDown } from "lucide-react";
import { controlSummary } from "../lib/actions";
import { addWorkflow, addWorkflowStep, moveWorkflowStep, patchWorkflowStep, removeWorkflow, removeWorkflowStep, renameWorkflow, workflowControlLocations, MAX_WORKFLOW_STEPS, MAX_WORKFLOWS } from "../lib/workflow";
import { enabledPluginManifests } from "../lib/plugin";
import { cancelWorkflow } from "../lib/nativeActions";
import type { Deck, Workflow } from "../lib/types";
import type { ObsConsole } from "../lib/useObsConsole";
import type { SystemConsole } from "../lib/useSystemConsole";
import type { PluginConsole } from "../lib/usePluginConsole";
import { ActionIcon } from "./ActionIcon";
import { ActionLibrary } from "./ActionLibrary";
import { Dropdown } from "./Dropdown";
import { HelpTooltip } from "./HelpTooltip";
import { Inspector } from "./Inspector";

export function WorkflowEditor({ deck, disabled, obs, system, plugin, onChange, onAddButton, onLocateControl, runningWorkflowIds = [], workflowStatusError = false }: {
  deck: Deck; disabled: boolean; obs: ObsConsole; system: SystemConsole; plugin: PluginConsole;
  onChange: (deck: Deck) => void; onAddButton: (workflow: Workflow) => void;
  onLocateControl: (pageId: string, sectionId: string, controlId: string) => void;
  runningWorkflowIds?: string[]; workflowStatusError?: boolean;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [stepId, setStepId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const drag = useRef<{ id: string; x: number; y: number; active: boolean } | null>(null);
  const [cancelBusy, setCancelBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLDialogElement>(null);
  const workflows = deck.workflows ?? [];
  const workflow = workflows.find(w => w.id === selectedId) ?? workflows[0];
  const locations = workflow ? workflowControlLocations(deck, workflow.id) : [];
  const running = !!workflow && !workflowStatusError && runningWorkflowIds.includes(workflow.id);
  const interrupt = <button type="button" className="button secondary small" disabled={!running || cancelBusy} onClick={async () => {
    if (!running || !workflow) return;
    setCancelBusy(true); setError(null);
    try { await cancelWorkflow(workflow.id); }
    catch { setError("Interruption could not be delivered. Inspect the workflow before retrying."); }
    finally { setCancelBusy(false); }
  }}>Interrupt</button>;
  const locate = (controlId: string) => {
    const location = locations.find(item => item.control.id === controlId);
    if (location) onLocateControl(location.page.id, location.section.id, location.control.id);
  };
  const move = (id: string, delta: number) => { if (!disabled && workflow) onChange(moveWorkflowStep(deck, workflow.id, id, delta)); };
  return <details className="panel workflow-editor" open>
    <summary className="panel-head"><span>Workflows</span><span className="panel-hint">{workflows.length || "Chain actions"}</span></summary>
    <div className="panel-body">
      <div className="workflow-toolbar">
        <button type="button" className="button secondary small" disabled={disabled || workflows.length >= MAX_WORKFLOWS}
          onClick={() => { const result = addWorkflow(deck); if (result) { onChange(result.deck); setSelectedId(result.workflow.id); setStepId(null); } }}><Plus size={15} aria-hidden="true" />New workflow</button>
        <HelpTooltip label="About workflows">Actions run in order. A failure or uncertain result stops the sequence. Earlier actions are not undone. No automatic retry or restart replay.</HelpTooltip>
      </div>
      {!workflow ? <p className="empty-note">Create a workflow, add actions, then assign it to a button.</p> : <>
        <Dropdown label="Edit workflow" value={workflow.id} options={workflows.map(w => ({ value: w.id, label: w.name }))}
          onChange={id => { setSelectedId(id); setStepId(null); }} />
        <label className="field"><span>Name</span><input key={`${workflow.id}-${workflow.name}`} defaultValue={workflow.name} maxLength={128} disabled={disabled}
          onBlur={event => {
            const name = event.currentTarget.value.trim();
            if (!name || new TextEncoder().encode(name).length > 128) {
              setError("Enter a workflow name of at most 128 bytes."); event.currentTarget.value = workflow.name; return;
            }
            setError(null); onChange(renameWorkflow(deck, workflow.id, name));
          }}
          onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { event.currentTarget.value = workflow.name; event.currentTarget.blur(); } }} /></label>
        <ol className="workflow-steps" aria-label="Workflow actions">
          {workflow.steps.map((item, index) => <li key={item.id} data-workflow-step={item.id}
            className={`workflow-step${item.id === stepId ? " is-selected" : ""}${item.id === draggingId ? " is-dragging" : ""}`}>
            <button type="button" className="icon-button section-drag" aria-label={`Reorder step ${index + 1}: ${item.label}`} aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" disabled={disabled}
              onKeyDown={event => { if (event.altKey && ["ArrowUp", "ArrowDown"].includes(event.key)) { event.preventDefault(); move(item.id, event.key === "ArrowUp" ? -1 : 1); } }}
              onPointerDown={event => { if (disabled || event.button !== 0) return; event.preventDefault(); event.currentTarget.focus(); event.currentTarget.setPointerCapture(event.pointerId); drag.current = { id: item.id, x: event.clientX, y: event.clientY, active: false }; }}
              onPointerMove={event => { const gesture = drag.current; if (gesture && !disabled && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) >= 5) { gesture.active = true; setDraggingId(gesture.id); } }}
              onPointerUp={event => { const gesture = drag.current; const hit = gesture?.active ? document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-workflow-step]")?.dataset.workflowStep : null;
                const from = workflow.steps.findIndex(s => s.id === gesture?.id); const to = workflow.steps.findIndex(s => s.id === hit);
                if (from >= 0 && to >= 0 && from !== to) move(gesture!.id, to - from);
                drag.current = null; setDraggingId(null); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
              onPointerCancel={() => { drag.current = null; setDraggingId(null); }} onLostPointerCapture={() => { drag.current = null; setDraggingId(null); }}><GripVertical size={16} aria-hidden="true" /></button>
            <button type="button" className="workflow-step-select" aria-expanded={item.id === stepId} onClick={() => setStepId(current => current === item.id ? null : item.id)}>
              <span className="workflow-step-number">{index + 1}</span><ActionIcon kind={item.action} size={18} /><span><strong>{item.label}</strong><small>{controlSummary(item)}</small></span>
            </button>
            <div className="workflow-step-moves"><button type="button" className="icon-button" disabled={disabled || index === 0} aria-label={`Move step ${index + 1} up`} onClick={() => move(item.id, -1)}><ArrowUp size={14} aria-hidden="true" /></button>
              <button type="button" className="icon-button" disabled={disabled || index === workflow.steps.length - 1} aria-label={`Move step ${index + 1} down`} onClick={() => move(item.id, 1)}><ArrowDown size={14} aria-hidden="true" /></button></div>
            {item.id === stepId ? <fieldset className="workflow-step-settings" disabled={disabled}><legend className="sr-only">Selected step configuration</legend><Inspector configurationOnly control={item} pageName={workflow.name} obs={obs} system={system} plugin={plugin} previewVolume={0}
              onPatch={patch => onChange(patchWorkflowStep(deck, workflow.id, item.id, patch))} onRemove={() => onChange(removeWorkflowStep(deck, workflow.id, item.id))}
              onPreviewPress={() => {}} onPreviewVolume={() => {}} /></fieldset> : null}
          </li>)}
        </ol>
        {workflow.steps.length === 0 ? <p className="empty-note">Add the first action. Nothing runs while editing.</p> : null}
        <div className="workflow-toolbar">
          <button type="button" className="button secondary small" disabled={disabled || workflow.steps.length >= MAX_WORKFLOW_STEPS}
            onClick={() => { picker.current?.showModal(); picker.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus(); }}><Plus size={15} aria-hidden="true" />Add action</button>
          <button type="button" className="button secondary small" disabled={disabled || !workflow.steps.length} onClick={() => onAddButton(workflow)}>Add button</button>
        </div>
        <div className={`workflow-control-actions${plugin.native ? " has-interrupt" : ""}`}>
          {locations.length <= 1 ? <button type="button" className="button secondary small" disabled={!locations.length} onClick={() => locate(locations[0].control.id)}>Locate control</button>
            : <Dropdown label="Locate controls" actionMenu value="" options={locations.map(({ page, section, control }) => ({
              value: control.id, label: control.label, description: `${page.name} / ${section.name}`,
            }))} onChange={locate} />}
          {plugin.native ? <div className="workflow-interrupt">
            {running ? interrupt : <HelpTooltip label="Interrupt unavailable" trigger={descriptionId => <span role="group" tabIndex={0} aria-label="Interrupt unavailable" aria-describedby={descriptionId}
              onPointerDown={event => event.currentTarget.focus()}>{interrupt}</span>}>
              Only available when the workflow is running.
            </HelpTooltip>}
          </div> : null}
        </div>
        {plugin.native && workflowStatusError ? <p className="settings-error" role="alert">Could not check workflow activity. Interrupt is unavailable until the connection recovers.</p> : null}
        {error ? <p className="settings-error" role="alert">{error}</p> : null}
        <ActionLibrary dialogRef={picker} pageName={workflow.name} stepsOnly manifests={enabledPluginManifests(plugin.snapshots)} disabled={disabled || workflow.steps.length >= MAX_WORKFLOW_STEPS}
          onAdd={(kind, options) => { if (!disabled) { const next = addWorkflowStep(deck, workflow.id, kind, options); onChange(next); setStepId(next.workflows?.find(w => w.id === workflow.id)?.steps.at(-1)?.id ?? null); } }} />
        <button type="button" className="button danger small workflow-delete" disabled={disabled || locations.length > 0} onClick={() => onChange(removeWorkflow(deck, workflow.id))}>Delete workflow</button>
        {locations.length > 0 ? <p className="field-note">Used by {locations.length} button(s). Reassign or remove them before deleting.</p> : null}
      </>}
    </div>
  </details>;
}
