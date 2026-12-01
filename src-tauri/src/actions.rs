//! Saved-control execution shared by native user gestures and authenticated
//! phone requests. No transport can supply an action, executable, or plugin args.

use std::{collections::HashMap, sync::{Arc, Mutex as SyncMutex, atomic::{AtomicBool, Ordering}}, time::Duration};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::{Mutex, Semaphore};
use crate::deck::{Control, ControlAction, Deck, DeckStore};
use crate::obs::{ObsError, ObsState};
use crate::plugin::{ErrorKind as PluginErrorKind, Outcome as PluginOutcome, PluginError, PluginRegistry};
use crate::system::{SystemError, SystemState};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandResult {
    pub id: String,
    pub state: CommandState,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub observed: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<&'static str>,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandState { Pending, Confirmed, NotApplied, Failed, Unknown }

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionErrorCode {
    InvalidRequest, DeckUnavailable, StaleRevision, ControlNotFound,
    CommandConflict, Busy, Capacity,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ActionError { pub code: ActionErrorCode, pub message: &'static str }
impl ActionError {
    pub(crate) fn new(code: ActionErrorCode) -> Self {
        let message = match code {
            ActionErrorCode::InvalidRequest => "Invalid saved-control request.",
            ActionErrorCode::DeckUnavailable => "Save a valid native deck before running controls.",
            ActionErrorCode::StaleRevision => "The saved deck changed. Load a fresh snapshot before sending actions.",
            ActionErrorCode::ControlNotFound => "The control is not in the saved deck.",
            ActionErrorCode::CommandConflict => "This command ID was already used with different input.",
            ActionErrorCode::Busy => "Too many actions are in flight.",
            ActionErrorCode::Capacity => "The desktop command registry is full. Restart the app before running more controls.",
        };
        Self { code, message }
    }
    fn invalid(message: &'static str) -> Self { Self { code: ActionErrorCode::InvalidRequest, message } }
}
impl std::fmt::Display for ActionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str(self.message) }
}
impl std::error::Error for ActionError {}

/// Missing is allowed; explicit null, strings and non-numbers are not.
pub(crate) fn command_value<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    f64::deserialize(d).map(Some)
}

pub(crate) fn validate_command_fields(id: &str, control_id: &str, value: Option<f64>) -> Result<(), ActionError> {
    fn valid_id(s: &str) -> bool { !s.is_empty() && s.len() <= 128 && !s.chars().any(char::is_control) }
    if !valid_id(id) { return Err(ActionError::invalid("The command ID is invalid.")); }
    if !valid_id(control_id) { return Err(ActionError::invalid("The control ID is invalid.")); }
    if value.is_some_and(|v| !v.is_finite() || v.abs() > 9_007_199_254_740_991.0) {
        return Err(ActionError::invalid("Target must be a finite safe number."));
    }
    Ok(())
}
pub(crate) fn find_control<'a>(deck: &'a Deck, id: &str) -> Option<&'a Control> {
    deck.pages.iter().flat_map(|page| &page.sections).flat_map(|section| &section.controls)
        .find(|control| control.id == id)
}
pub(crate) fn validate_action_value(control: &Control, value: Option<f64>) -> Result<(), ActionError> {
    if control.presentation.as_deref() == Some("value") {
        return Err(ActionError::invalid("Read-only values cannot execute actions."));
    }
    if value.is_some() && control.presentation.as_deref() == Some("button") {
        return Err(ActionError::invalid("Button presentations use their saved configuration."));
    }
    match control.action {
        ControlAction::Volume { .. } => {
            if value.is_some_and(|v| !v.is_finite() || !(0.0..=100.0).contains(&v)) {
                return Err(ActionError::invalid("Volume must be a finite number between 0 and 100."));
            }
        }
        ControlAction::Plugin { .. } if matches!(control.presentation.as_deref(), Some("slider" | "dial" | "toggle-switch" | "toggle-button")) => {
            if value.is_none() { return Err(ActionError::invalid("This presentation requires an explicit target.")); }
        }
        _ if value.is_some() => return Err(ActionError::invalid("This control does not accept a target value.")),
        _ => (),
    }
    Ok(())
}

/// The SAME dispatcher is held by AppState and the phone service, serializing
/// read/modify/read sequences across both transports. Adapters own deadlines;
/// no outer timeout drops a possibly executing plugin or repeats an action.
pub struct ActionDispatcher {
    obs: Arc<ObsState>,
    system: Arc<SystemState>,
    plugin: Arc<PluginRegistry>,
    effect: Mutex<()>,
    workflows: SyncMutex<HashMap<String, Arc<AtomicBool>>>,
}
impl ActionDispatcher {
    pub fn new(obs: Arc<ObsState>, system: Arc<SystemState>, plugin: Arc<PluginRegistry>) -> Self {
        Self { obs, system, plugin, effect: Mutex::new(()), workflows: SyncMutex::new(HashMap::new()) }
    }
    pub fn running_workflows(&self) -> Vec<String> {
        self.workflows.lock().unwrap_or_else(|e| e.into_inner()).keys().cloned().collect()
    }

    /// Cancellation stops later steps, never drops an already dispatched side effect.
    pub fn cancel_workflow(&self, workflow_id: &str) {
        if let Some(cancelled) = self.workflows.lock().unwrap_or_else(|e| e.into_inner()).get(workflow_id) {
            cancelled.store(true, Ordering::SeqCst);
        }
    }

    pub async fn execute_saved(self: &Arc<Self>, id: &str, control: &Control, deck: &Deck, value: Option<f64>) -> Result<CommandResult, ActionError> {
        if !matches!(control.action, ControlAction::Workflow { .. }) { return self.execute(id, control, value).await; }
        let dispatcher = self.clone();
        let (owned_id, control, deck) = (id.to_owned(), control.clone(), deck.clone());
        // A disconnected phone must not abandon an admitted sequence or release its overlap guard.
        let worker = tokio::spawn(async move { dispatcher.execute_workflow(&owned_id, &control, &deck, value).await });
        worker.await.unwrap_or_else(|_| Ok(interrupted_result(id, false)))
    }

    async fn execute_workflow(&self, id: &str, control: &Control, deck: &Deck, value: Option<f64>) -> Result<CommandResult, ActionError> {
        let ControlAction::Workflow { workflow_id } = &control.action else { return Err(ActionError::invalid("Not a workflow button.")); };
        validate_command_fields(id, &control.id, value)?;
        validate_action_value(control, value)?;
        let Some(workflow) = deck.workflows.iter().find(|w| w.id == *workflow_id) else {
            return Ok(failed_result(id, "The saved workflow is missing. Choose a workflow in the desktop editor.".into()));
        };
        if workflow.steps.is_empty() { return Ok(failed_result(id, "Add at least one action to this workflow.".into())); }
        let cancelled = Arc::new(AtomicBool::new(false));
        {
            let mut running = self.workflows.lock().unwrap_or_else(|e| e.into_inner());
            if running.contains_key(workflow_id) { return Ok(failed_result(id, "This workflow is already running. No second run was started.".into())); }
            running.insert(workflow_id.clone(), cancelled.clone());
        }
        let _run = WorkflowGuard { dispatcher: self, id: workflow_id };
        let started = tokio::time::Instant::now();
        let _effect = self.effect.lock().await;
        // Preflight every step before the first side effect; adapters still revalidate at execution.
        for (index, step) in workflow.steps.iter().enumerate() {
            if cancelled.load(Ordering::SeqCst) || started.elapsed() >= Duration::from_secs(120) {
                return Ok(workflow_stopped(id, CommandState::Failed, index + 1, "Workflow stopped during validation. No actions were started.".into()));
            }
            if let Err(message) = self.preflight_step(step).await {
                return Ok(workflow_stopped(id, CommandState::Failed, index + 1, format!("Step {}: {message} No actions were started.", index + 1)));
            }
        }
        for (index, step) in workflow.steps.iter().enumerate() {
            if cancelled.load(Ordering::SeqCst) {
                return Ok(workflow_stopped(id, CommandState::Failed, index + 1, format!("Workflow cancelled before step {}. Earlier actions were not undone.", index + 1)));
            }
            // Adapters bound each action; do not drop an executing future on timeout.
            if started.elapsed() >= Duration::from_secs(120) {
                return Ok(workflow_stopped(id, CommandState::Failed, index + 1, format!("Workflow stopped before step {} after its time limit. Earlier actions were not undone.", index + 1)));
            }
            let mut result = self.execute_action(id, step, None).await?;
            if result.state != CommandState::Confirmed {
                result.message = format!("Workflow stopped at step {}: {} Earlier actions were not undone; inspect state before retrying.", index + 1, result.message);
                // Media-key delivery is routine for one action, but stops a workflow with an uncertain outcome.
                return Ok(workflow_stopped(id, result.state, index + 1, result.message));
            }
        }
        Ok(CommandResult { id: id.into(), state: CommandState::Confirmed, message: "Workflow completed.".into(), code: None, observed: None })
    }

    async fn preflight_step(&self, step: &Control) -> Result<(), &'static str> {
        validate_action_value(step, None).map_err(|_| "The saved action is invalid.")?;
        match &step.action {
            ControlAction::Workflow { .. } => return Err("Nested workflows are not supported."),
            ControlAction::ObsScene { scene, .. } => {
                let snapshot = self.obs.snapshot().await.map_err(|_| "Connect OBS first.")?;
                if !snapshot.connected || !snapshot.scenes.contains(scene) { return Err("Connect OBS and choose an available scene."); }
            }
            ControlAction::Plugin { plugin_id, plugin_action, plugin_args } => {
                let snapshot = self.plugin.snapshot(plugin_id).await.map_err(|_| "Connect the trusted plugin first.")?;
                if snapshot.status != crate::plugin::ConnectionStatus::Connected || snapshot.last_error.is_some() {
                    return Err("Connect the trusted plugin first.");
                }
                let action = snapshot.manifest.as_ref().and_then(|m| m.actions.iter().find(|a| a.id == *plugin_action))
                    .ok_or("The plugin action is unavailable.")?;
                if !crate::plugin::arguments(action, &Value::Object(plugin_args.clone())) { return Err("Check the saved plugin arguments."); }
                for (key, field) in &action.config {
                    if let crate::plugin::ConfigField::Integer { choices_key: Some(choices_key), .. } = field {
                        let choices = snapshot.state.as_ref().and_then(|s| s.get(choices_key)).and_then(Value::as_array)
                            .filter(|rows| rows.len() <= 256).ok_or("Refresh and select an available plugin entity.")?;
                        let mut matching = choices.iter().filter(|row| row.get("value") == plugin_args.get(key));
                        if matching.next().and_then(|row| row.get("available")) != Some(&Value::Bool(true)) || matching.next().is_some() {
                            return Err("Refresh and select an available plugin entity.");
                        }
                    }
                }
            }
            ControlAction::MicMute => { self.system.microphone_snapshot().await.map_err(|_| "The system microphone is unavailable.")?; }
            ControlAction::Volume { .. } => { self.system.output_snapshot().await.map_err(|_| "System output volume is unavailable.")?; }
            ControlAction::MediaPlayPause => { self.system.media_snapshot().await.map_err(|_| "System media controls are unavailable.")?; }
        }
        Ok(())
    }

    /// Only declared boolean/choice observations accompany remote presentation metadata.
    pub async fn presentation_plugins(&self) -> std::collections::BTreeMap<String, crate::plugin::PluginSnapshot> {
        let mut snapshots = self.plugin.snapshots().await;
        for snapshot in snapshots.values_mut() {
            let mut observed = serde_json::Map::new();
            if snapshot.last_error.is_none() && snapshot.status == crate::plugin::ConnectionStatus::Connected {
                if let (Some(manifest), Some(state)) = (&snapshot.manifest, &snapshot.state) {
                    for action in &manifest.actions {
                        for field in action.config.values() {
                            if let crate::plugin::ConfigField::Boolean { control: Some(control) } = field {
                                if control.entity_key.is_some() {
                                    if let Some(value) = state.get(&control.state_key).and_then(display_choices) {
                                        observed.insert(control.state_key.clone(), value);
                                    }
                                } else if let Some(value) = state.get(&control.state_key).filter(|v| v.is_boolean()) {
                                    observed.insert(control.state_key.clone(), value.clone());
                                }
                            }
                        }
                    }
                    for binding in manifest.values.iter().flatten() {
                        if let Some(value) = state.get(&binding.state_key).and_then(display_choices) {
                            observed.insert(binding.state_key.clone(), value);
                        }
                    }
                }
            }
            snapshot.state = (snapshot.status == crate::plugin::ConnectionStatus::Connected).then_some(observed);
        }
        snapshots
    }
    /// Explicit observation only: no action admission, execution, replay or retries.
    pub async fn refresh_value(&self, control: &Control) -> Result<(), ActionError> {
        if control.presentation.as_deref() != Some("value") { return Err(ActionError::invalid("Not a read-only value.")); }
        let ControlAction::Plugin { plugin_id, plugin_action, .. } = &control.action else { return Err(ActionError::invalid("Not a plugin value.")); };
        let _effect = self.effect.try_lock().map_err(|_| ActionError::invalid("Another request is pending."))?;
        let snapshots = self.plugin.snapshots().await;
        if !snapshots.get(plugin_id).and_then(|s| s.manifest.as_ref()).is_some_and(|m|
            m.values.iter().flatten().any(|v| &v.id == plugin_action)) {
            return Err(ActionError::invalid("Connect the matching plugin first."));
        }
        self.plugin.state(plugin_id).await.map_err(|_| ActionError::invalid("Reading failed. Check the plugin in desktop Settings."))?;
        Ok(())
    }
    /// Rust-only dispatcher. Transports must resolve the control from DeckStore
    /// and bound admission before calling; this is not a frontend action API.
    pub async fn execute(&self, id: &str, control: &Control, value: Option<f64>) -> Result<CommandResult, ActionError> {
        validate_command_fields(id, &control.id, value)?;
        validate_action_value(control, value)?;
        let _effect = self.effect.lock().await;
        self.execute_action(id, control, value).await
    }
    async fn execute_action(&self, id: &str, control: &Control, value: Option<f64>) -> Result<CommandResult, ActionError> {
        let result = match &control.action {
            ControlAction::Workflow { .. } => return Err(ActionError::invalid("Resolve workflows from the saved deck.")),
            ControlAction::ObsScene { scene, .. } => match self.obs.switch_scene(scene).await {
                Ok(outcome) => CommandResult {
                    id: id.to_string(),
                    state: if outcome.confirmed { CommandState::Confirmed } else { CommandState::NotApplied },
                    message: if outcome.confirmed { "Action confirmed." } else { "OBS did not report the requested scene." }.to_string(),
                    code: None,
                    observed: serde_json::to_value(&outcome).ok(),
                },
                Err(error) => obs_error_result(id, error),
            },
            ControlAction::MicMute => match self.system.microphone_snapshot().await {
                Ok(before) => match self.system.set_microphone_muted(!before.muted).await {
                    Ok(outcome) => CommandResult {
                        id: id.to_string(),
                        state: if outcome.confirmed { CommandState::Confirmed } else { CommandState::NotApplied },
                        message: if outcome.confirmed { "Action confirmed." } else { "The microphone did not report the requested mute state." }.to_string(),
                        code: None,
                        observed: serde_json::to_value(&outcome).ok(),
                    },
                    Err(error) => system_error_result(id, error),
                },
                Err(error) => failed_result(id, error.to_string()),
            },
            ControlAction::MediaPlayPause => match self.system.media_play_pause().await {
                Ok(outcome) => CommandResult {
                    id: id.to_string(),
                    state: if outcome.confirmed { CommandState::Confirmed } else { CommandState::NotApplied },
                    message: if outcome.confirmed { "Action confirmed." } else { "The media player did not report the expected state." }.to_string(),
                    code: None,
                    observed: serde_json::to_value(&outcome).ok(),
                },
                Err(error) => system_error_result(id, error),
            },
            ControlAction::Plugin { plugin_id, plugin_action, plugin_args } => {
                let outcome = if let Some(value) = value {
                    self.plugin.execute_value(plugin_id.clone(), plugin_action.clone(), Value::Object(plugin_args.clone()), value,
                        matches!(control.presentation.as_deref(), Some("toggle-switch" | "toggle-button"))).await
                } else {
                    self.plugin.execute(plugin_id.clone(), plugin_action.clone(), Value::Object(plugin_args.clone())).await
                };
                match outcome {
                    Ok(snapshot) => CommandResult {
                        id: id.to_string(), state: CommandState::Confirmed,
                        message: "Plugin action completed and state was read.".to_string(),
                        observed: snapshot.state.map(Value::Object), code: None,
                    },
                    Err(error) => plugin_error_result(id, error),
                }
            }
            ControlAction::Volume { volume } => {
                match self.system.set_output_volume(value.unwrap_or(*volume)).await {
                    Ok(outcome) => CommandResult {
                        id: id.to_string(),
                        state: if outcome.confirmed { CommandState::Confirmed } else { CommandState::NotApplied },
                        message: if outcome.confirmed { "Action confirmed." } else { "The output volume did not report the requested level." }.to_string(),
                        code: None,
                        observed: serde_json::to_value(&outcome).ok(),
                    },
                    Err(error) => system_error_result(id, error),
                }
            }
        };
        Ok(result)
    }
}
fn workflow_stopped(id: &str, state: CommandState, step: usize, message: String) -> CommandResult {
    CommandResult { id: id.into(), state, message, code: Some("workflow_stopped"), observed: Some(serde_json::json!({"workflowStep":step})) }
}

struct WorkflowGuard<'a> { dispatcher: &'a ActionDispatcher, id: &'a str }
impl Drop for WorkflowGuard<'_> {
    fn drop(&mut self) { self.dispatcher.workflows.lock().unwrap_or_else(|e| e.into_inner()).remove(self.id); }
}

// Project only the declared display contract; never forward arbitrary plugin state to phones.
fn display_choices(value: &Value) -> Option<Value> {
    let choices = value.as_array()?;
    if choices.len() > 256 { return None; }
    let mut projected = Vec::new();
    for choice in choices {
        let number = choice.get("value").filter(|v| zdeck_schema::plugin::integer(v).is_some())?;
        let label = choice.get("label")?.as_str()?;
        if label.is_empty() || label.chars().count() > 320 || label.chars().any(char::is_control) { return None; }
        let available = choice.get("available")?.as_bool()?;
        let mut row = serde_json::json!({"value":number,"label":label,"available":available});
        if let Some(description) = choice.get("description").and_then(Value::as_str).filter(|s| !s.is_empty() && s.chars().count() <= 320 && !s.chars().any(char::is_control)) {
            row["description"] = Value::from(description);
        }
        if let Some(o) = choice.get("observation") {
            let v = o.get("value")?;
            let unit = o.get("unit")?.as_str()?;
            let at = o.get("observedAtMs").filter(|v| zdeck_schema::plugin::integer(v).is_some_and(|n| n > 0.0))?;
            if !(v.is_null() || v.is_boolean() || v.as_f64().is_some_and(|n| n.is_finite() && n.abs() <= 9_007_199_254_740_991.0))
                || unit.chars().count() > 24 || unit.chars().any(char::is_control) { return None; }
            row["observation"] = serde_json::json!({"value":v,"unit":unit,"observedAtMs":at});
        }
        projected.push(row);
    }
    Some(Value::Array(projected))
}
fn failed_result(id: &str, message: String) -> CommandResult {
    CommandResult { id: id.to_string(), state: CommandState::Failed, code: None, message, observed: None }
}
fn plugin_error_result(id: &str, error: PluginError) -> CommandResult {
    let (state, code, message) = if error.outcome == PluginOutcome::Unknown {
        (CommandState::Unknown, "plugin_outcome_unknown", "Plugin action may have executed. Inspect state before manually retrying.")
    } else if matches!(error.kind, PluginErrorKind::Unavailable | PluginErrorKind::Stopped) {
        (CommandState::Failed, "plugin_unavailable", "Connect the trusted plugin in the desktop app first.")
    } else {
        (CommandState::Failed, "plugin_setup_required", "Check the plugin connection and saved action configuration in the desktop app.")
    };
    CommandResult { id: id.to_string(), state, code: Some(code), message: message.to_string(), observed: None }
}
fn obs_error_result(id: &str, error: ObsError) -> CommandResult {
    let state = match error {
        ObsError::Timeout { .. } | ObsError::Disconnected { .. } | ObsError::RequestFailed { .. } => CommandState::Unknown,
        _ => CommandState::Failed,
    };
    CommandResult { id: id.to_string(), state, message: error.to_string(), code: None, observed: None }
}
fn system_error_result(id: &str, error: SystemError) -> CommandResult {
    let code = match &error {
        SystemError::Unsupported { .. } => Some("platform_unsupported"),
        SystemError::MediaKeySent { .. } => Some("media_key_sent"),
        _ => None,
    };
    let state = match error {
        SystemError::Timeout { .. } | SystemError::OutcomeUnknown { .. } | SystemError::MediaKeySent { .. } => CommandState::Unknown,
        _ => CommandState::Failed,
    };
    CommandResult { id: id.to_string(), state, message: error.to_string(), code, observed: None }
}
#[cfg(test)]
mod platform_tests {
    use super::*;
    #[test]
    fn unsupported_system_actions_keep_a_machine_readable_reason() {
        let result = system_error_result("test", SystemError::Unsupported { message: "This backend is unavailable".into() });
        assert_eq!(result.state, CommandState::Failed);
        assert_eq!(result.code, Some("platform_unsupported"));
    }
    #[test]
    fn sent_media_keys_are_distinct_from_genuine_unknown_outcomes() {
        let sent = system_error_result("media", SystemError::MediaKeySent { message: "Media key sent".into() });
        assert_eq!(sent.state, CommandState::Unknown);
        assert_eq!(sent.code, Some("media_key_sent"));
        assert!(sent.observed.is_none());
        let wire = serde_json::to_value(&sent).unwrap();
        assert_eq!(wire["state"], "unknown");
        assert_eq!(wire["code"], "media_key_sent");
        assert!(wire.get("observed").is_none());
        for error in [
            SystemError::OutcomeUnknown { message: "Media key sent; playback is unobservable".into() },
            SystemError::Timeout { message: "Native request deadline".into() },
        ] {
            let result = system_error_result("media", error);
            assert_eq!(result.state, CommandState::Unknown);
            assert!(result.observed.is_none());
            assert_eq!(result.code, None);
        }
    }
}
pub(crate) fn interrupted_result(id: &str, plugin: bool) -> CommandResult {
    CommandResult {
        id: id.to_string(), state: CommandState::Unknown,
        code: plugin.then_some("plugin_outcome_unknown"),
        message: "The action was interrupted before its result was recorded.".to_string(), observed: None,
    }
}
fn pending_result(id: &str) -> CommandResult {
    CommandResult { id: id.to_string(), state: CommandState::Pending, code: None, message: "Action accepted.".to_string(), observed: None }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DesktopCommand {
    pub command_id: String,
    pub revision: u64,
    pub control_id: String,
    #[serde(default, deserialize_with = "command_value")]
    pub value: Option<f64>,
}
#[derive(Clone)]
struct DesktopRecord { control_id: String, value: Option<f64>, result: CommandResult }
type Records = Arc<Mutex<HashMap<String, DesktopRecord>>>;

/// Native-only admission/dedup. This deliberately has no device/auth registry.
/// IDs are never evicted/reused during the session: a full registry fails closed
/// instead of allowing an old uncertain action to execute again.
pub struct DesktopActions {
    dispatcher: Arc<ActionDispatcher>,
    records: Records,
    slots: Arc<Semaphore>,
}
impl DesktopActions {
    pub const CAPACITY: usize = 4096;
    pub const MAX_INFLIGHT: usize = 4;
    pub fn new(dispatcher: Arc<ActionDispatcher>) -> Self {
        Self { dispatcher, records: Arc::new(Mutex::new(HashMap::new())), slots: Arc::new(Semaphore::new(Self::MAX_INFLIGHT)) }
    }
    pub async fn run(&self, store: &DeckStore, command: DesktopCommand) -> Result<CommandResult, ActionError> {
        validate_command_fields(&command.command_id, &command.control_id, command.value)?;
        if let Some(result) = self.existing(&command).await? { return Ok(result); }
        let permit = self.slots.clone().try_acquire_owned().map_err(|_| ActionError::new(ActionErrorCode::Busy))?;
        let snapshot = store.load().await.map_err(|_| ActionError::new(ActionErrorCode::DeckUnavailable))?;
        if !snapshot.exists { return Err(ActionError::new(ActionErrorCode::DeckUnavailable)); }
        if snapshot.revision != command.revision { return Err(ActionError::new(ActionErrorCode::StaleRevision)); }
        let control = find_control(&snapshot.deck, &command.control_id).ok_or_else(|| ActionError::new(ActionErrorCode::ControlNotFound))?.clone();
        validate_action_value(&control, command.value)?;
        let plugin = matches!(&control.action, ControlAction::Plugin { .. });
        let mut records = self.records.lock().await;
        if let Some(record) = records.get(&command.command_id) { return Self::matching(record, &command); }
        if records.len() >= Self::CAPACITY { return Err(ActionError::new(ActionErrorCode::Capacity)); }
        records.insert(command.command_id.clone(), DesktopRecord {
            control_id: command.control_id.clone(), value: command.value, result: pending_result(&command.command_id),
        });
        drop(records);
        // No await between reservation and spawn: caller cancellation cannot
        // abandon an admitted ID, mutation, permit or eventual result update.
        let dispatcher = self.dispatcher.clone();
        let records = self.records.clone();
        let id = command.command_id.clone();
        let worker = tokio::spawn(async move {
            let mut guard = DesktopGuard { records: records.clone(), id: command.command_id.clone(), plugin, complete: false };
            let _permit = permit;
            let result = dispatcher.execute_saved(&command.command_id, &control, &snapshot.deck, command.value).await;
            if let Some(record) = records.lock().await.get_mut(&command.command_id) {
                record.result = result.clone().unwrap_or_else(|_| interrupted_result(&command.command_id, plugin));
            }
            guard.complete = true;
            result
        });
        worker.await.unwrap_or_else(|_| Ok(interrupted_result(&id, plugin)))
    }
    fn matching(record: &DesktopRecord, command: &DesktopCommand) -> Result<CommandResult, ActionError> {
        // Revision is excluded, just as on the phone: a duplicate can retrieve
        // its result after a save, but can never run again against new bindings.
        if record.control_id != command.control_id || record.value != command.value {
            return Err(ActionError::new(ActionErrorCode::CommandConflict));
        }
        Ok(record.result.clone())
    }
    async fn existing(&self, command: &DesktopCommand) -> Result<Option<CommandResult>, ActionError> {
        self.records.lock().await.get(&command.command_id).map(|r| Self::matching(r, command)).transpose()
    }
}
struct DesktopGuard { records: Records, id: String, plugin: bool, complete: bool }
impl Drop for DesktopGuard {
    fn drop(&mut self) {
        if self.complete { return; }
        let records = self.records.clone();
        let id = self.id.clone();
        let plugin = self.plugin;
        tokio::spawn(async move {
            if let Some(record) = records.lock().await.get_mut(&id) {
                if record.result.state == CommandState::Pending { record.result = interrupted_result(&id, plugin); }
            }
        });
    }
}
