# Workflows

Workflows are first-party, reusable lists of actions. Plugins provide actions; zDeck owns their ordering, persistence and execution. There is no node editor or workflow plugin to install.

## Create and use one

1. In the editor's Inspector sidebar, expand **Workflows** and choose **New workflow**.
2. Name it, then choose **Add action**. The picker contains built-in actions and actions from enabled, trusted plugins, but not read-only values or other workflows.
3. Select a block to expand its settings inside the same card; select it again to collapse. Only one block's settings are open at a time. Choose **Action** to change its action using the same searchable, category-filtered picker used when adding a control. Plugin steps use fixed saved arguments, such as **Turn on** or **Turn off**, rather than a live toggle presentation.
4. Drag a block's grip to reorder it. Alternatively, focus the grip and press **Alt + Up/Down**, or use the block's move buttons.
5. Choose **Add button** to add a button to the current page/section. Existing buttons can select the workflow through the Inspector's Action picker; the normal Add control picker also lists saved workflows. Multiple buttons can reference one workflow.

Edits save through the normal deck persistence path. Previewing a button never runs its steps. To execute from the desktop, use **Run controls on this computer**, then press the workflow button. An authenticated, armed companion phone can use the same saved button.

Remove or reassign referencing buttons before deleting a workflow. Use **Locate control** below the usage count to jump to and select the only referencing button without running it. If there are multiple, **Locate controls** opens a menu with each button's label, page and section; choose one to jump to it. A restored Trash button whose workflow no longer exists remains saved but cannot execute; select a valid workflow in its Inspector. Workflow edits participate in the existing session undo/redo history.

## Execution and safety

- The desktop resolves the workflow and its steps from the saved deck revision. Phones send only a saved control ID and command ID, never a list of actions or plugin arguments.
- Preflight checks every step before any action executes: saved configuration, OBS scene availability, plugin connection/manifest/arguments and declared entity availability, and readable system controls. These are point-in-time checks, not a guarantee that an integration stays available.
- Steps run sequentially through the existing shared action engine. The sequence holds the shared effect lock so other dispatched controls do not interleave with its steps. Independent applications and direct integration settings controls can still change external state.
- Each step must return confirmed before the next starts. Confirmation follows the adapter's contract, not necessarily completion of a physical transition. An unobservable media-key result stops the workflow as uncertain; it remains a routine, non-warning result for a standalone media button.
- A failed, not-applied or uncertain step stops the sequence. Desktop and phone results identify its step number. Earlier effects are **not undone**. There is no automatic rollback, retry or replay.
- The same workflow cannot overlap itself, including through different buttons or clients. Existing command-ID deduplication covers the entire sequence.
- **Interrupt** in the desktop workflow editor requests cancellation. It is enabled only while the selected workflow is running, including runs started by a companion phone. Activity is checked every half second while the editor is visible; if the check fails, Interrupt is disabled and an error is shown. When idle, its disabled-state tooltip says **Only available when the workflow is running.** It stops later steps, not an action already sent, and is not rollback. A disconnected caller does not abandon an admitted desktop sequence or release its overlap guard.
- Limits are 64 workflows per deck and 64 steps per workflow, within the existing deck byte budget. Execution checks a 120-second budget between preflight checks and actions; an adapter's already-running bounded operation finishes before stopping. It is not a hard deadline that drops a possibly executing side effect.
- Definitions persist, credentials remain in the OS credential store, and cancellation/admission/results are session-only. Restart never resumes or replays a run.

## Compatibility and verification

Schema **v5** adds optional `workflows: [{ id, name, steps }]` and button bindings `{ action: "workflow", workflowId }`. Steps reuse the saved-control shape with fixed saved arguments (button or omitted presentation) and no nested workflow actions. Empty definitions may be saved while editing, but cannot run. Existing single-action controls remain unchanged. Valid v1–v4 documents migrate in memory at trusted local/native load boundaries; the next explicit save writes v5. Phone snapshots require v5. Older apps cannot read v5 documents, so back up before downgrading; this feature does not add automatic backups or export/import.

Automated coverage includes TypeScript editing/validation/restart round trips, Rust schema migration, fake-backed native ordering/failure/preflight/overlap/cancellation/caller-disconnect checks, authenticated HTTP phone execution and payload-injection rejection, and Storybook keyboard/configuration/narrow-layout checks. A local Brave full-app check also exercises real pointer dragging, button binding, deletion protection and reload persistence. These checks do not establish physical Home Assistant/OBS behavior, real-phone operation, or Windows/Linux/macOS native runtime parity.

The broader browser smoke suite currently reports layout/settings failures and aborts at its fake-native pairing check; workflow-specific browser checks pass separately. Do not treat the broad smoke run as green.

Branching, loops, delays, nesting, automatic triggers and a graphical editor are outside this first version.
