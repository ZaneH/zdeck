//! Private loopback HTTP/WebSocket service for the phone PWA.
//!
//! The service is explicitly started from the native desktop shell. It binds
//! only loopback, serves the bundled PWA and a narrow read-only API from the
//! configured public origin, and executes only saved deck actions. It has no
//! HTTP admin routes: invitations and device approval happen through Tauri
//! commands only.
//!
//! Approved credential verifiers survive stop/restart in a separate native
//! trust file. Invitations, pending requests and command state remain ephemeral.

use std::collections::{HashMap, VecDeque};
use std::fmt::Write as _;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::body::to_bytes;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path, Request, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode, Uri};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::Router;
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine as _;
use futures_util::{Sink, SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha1_smol::Sha1;
use sha2::{Digest, Sha256};
use tokio::net::TcpListener;
use tokio::sync::{broadcast, Mutex, OwnedSemaphorePermit, Semaphore};
use tokio_websockets::{CloseCode, Limits as WsLimits, Message, ServerBuilder};
use url::Url;

use crate::deck::{ControlAction, Deck, DeckSnapshot, DeckStore};
use crate::theme_store::{ThemeStore, ThemeStoreError};
use zdeck_schema::theme_package::CustomThemeReference;
use crate::obs::ObsState;
use crate::system::SystemState;
use crate::plugin::PluginRegistry;
use crate::actions::{command_value, find_control, interrupted_result, validate_action_value, validate_command_fields, ActionDispatcher};
pub use crate::actions::{CommandResult, CommandState};

/// Default loopback port. The listener is never exposed on a LAN interface.
pub const DEFAULT_PORT: u16 = 45829;
/// HttpOnly device cookie. The `__Host-` prefix requires Secure, Path=/, and no Domain.
pub const COOKIE_NAME: &str = "__Host-deck-device";
mod persistence;
use persistence::{SavedDevice, TrustStore};
const SESSION_SECONDS: u64 = 180 * 24 * 60 * 60;
const SESSION_MS: u64 = SESSION_SECONDS * 1000;
const PROTOCOL_VERSION: u8 = 1;
const WEBSOCKET_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const PUBLIC_CSP: &str = "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

/// Bounded service limits. Tests may lower these; production uses `Default`.
#[derive(Debug, Clone, Copy)]
pub struct Limits {
    pub max_body_bytes: usize,
    pub max_pair_attempts: usize,
    pub pair_window: Duration,
    pub invitation_ttl: Duration,
    pub pending_ttl: Duration,
    pub max_pending: usize,
    pub max_devices: usize,
    pub max_approved: usize,
    pub command_cache: usize,
    pub command_ttl: Duration,
    pub command_rate: usize,
    pub command_window: Duration,
    pub max_inflight_commands: usize,
    pub max_sockets: usize,
    pub max_socket_payload: usize,
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            max_body_bytes: 16 * 1024,
            max_pair_attempts: 12,
            pair_window: Duration::from_secs(60),
            invitation_ttl: Duration::from_secs(120),
            pending_ttl: Duration::from_secs(10 * 60),
            max_pending: 16,
            max_devices: 64,
            max_approved: 32,
            command_cache: 256,
            command_ttl: Duration::from_secs(5 * 60),
            command_rate: 12,
            command_window: Duration::from_secs(10),
            max_inflight_commands: 4,
            max_sockets: 32,
            max_socket_payload: 512 * 1024,
        }
    }
}

/// Injectable clock so tests can exercise expiry without sleeping for minutes.
pub trait Clock: Send + Sync + 'static {
    fn now(&self) -> Instant;
    fn now_ms(&self) -> u64;
}

/// Production clock.
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> Instant {
        Instant::now()
    }

    fn now_ms(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_millis() as u64)
            .unwrap_or(0)
    }
}

/// A public static asset returned by the injected provider.
#[derive(Debug, Clone)]
pub struct PublicAsset {
    pub bytes: Vec<u8>,
    pub mime: String,
}

/// Narrow asset resolver. The Tauri app supplies its bundled resolver; tests
/// supply a tiny in-memory map. Only the exact public paths below are served.
pub trait AssetProvider: Send + Sync + 'static {
    fn get(&self, path: &str) -> Option<PublicAsset>;
}

/// External HTTPS reverse-proxy configuration, NOT a listener/TLS setting.
/// Both modes always bind only IPv4 loopback; local_https requires a separately
/// configured LAN proxy with a certificate trusted by the phone.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConnectionMode { #[default] Tailscale, LocalHttps }

/// Configuration for one service instance. It is assembled by the native admin
/// command from the same shared adapter instances the desktop UI uses.
pub struct ServiceConfig {
    pub origin: String,
    pub mode: ConnectionMode,
    pub port: u16,
    pub deck: Arc<DeckStore>,
    pub actions: Arc<ActionDispatcher>,
    pub assets: Arc<dyn AssetProvider>,
    pub clock: Arc<dyn Clock>,
    pub limits: Limits,
    /// Optional installed external theme catalog. Missing access hides definitions,
    /// never the deck.
    pub themes: Option<Arc<ThemeStore>>,
    pub theme_settings: Arc<crate::theme_settings::ThemeSettingsState>,
}

impl ServiceConfig {
    pub fn new(
        origin: impl Into<String>,
        deck: Arc<DeckStore>,
        obs: Arc<ObsState>,
        system: Arc<SystemState>,
        plugin: Arc<PluginRegistry>,
        assets: Arc<dyn AssetProvider>,
    ) -> Self {
        Self {
            origin: origin.into(),
            mode: ConnectionMode::default(),
            port: DEFAULT_PORT,
            deck,
            actions: Arc::new(ActionDispatcher::new(obs, system, plugin)),
            assets,
            clock: Arc::new(SystemClock),
            limits: Limits::default(),
            themes: None,
            theme_settings: Arc::default(),
        }
    }

    pub fn with_themes(mut self, themes: Arc<ThemeStore>) -> Self {
        self.themes = Some(themes);
        self
    }
}

/// Sanitized admin error returned to the native shell.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RemoteError {
    NotRunning { message: String },
    AlreadyRunning { message: String },
    InvalidOrigin { message: String },
    Bind { message: String },
    Conflict { message: String },
    NotFound { message: String },
    Unavailable { message: String },
    Internal { message: String },
}

impl RemoteError {
    fn not_running() -> Self {
        Self::NotRunning {
            message: "The private phone service is not running.".to_string(),
        }
    }

    fn already_running() -> Self {
        Self::AlreadyRunning {
            message: "The private phone service is already running.".to_string(),
        }
    }

    fn invalid_origin(mode: ConnectionMode) -> Self {
        Self::InvalidOrigin {
            message: match mode {
                ConnectionMode::Tailscale => "Use a valid HTTPS .ts.net origin on port 443, without credentials, path, query or fragment.",
                ConnectionMode::LocalHttps => "Use an HTTPS origin for a private IPv4, local IPv6, or .local/.lan/.home.arpa hostname, with port 1–65535 and no credentials, path, query or fragment. Configure a trusted-certificate LAN reverse proxy separately.",
            }.to_string(),
        }
    }

    fn bind() -> Self {
        Self::Bind {
            message: "Could not bind the private phone service to 127.0.0.1. Check whether the port is already in use.".to_string(),
        }
    }

    fn internal() -> Self {
        Self::Internal {
            message: "The private phone service could not complete that operation.".to_string(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceStatus {
    Pending,
    Approved,
    Denied,
    Revoked,
    Expired,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceView {
    pub request_id: String,
    pub name: String,
    pub status: DeviceStatus,
    pub created_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvitationView {
    pub invitation: String,
    pub code: String,
    pub url: String,
    pub expires_at_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    pub running: bool,
    pub mode: Option<ConnectionMode>,
    pub origin: Option<String>,
    pub port: Option<u16>,
    pub pending_devices: usize,
    pub approved_devices: usize,
    pub connected_sockets: usize,
    pub error: Option<String>,
}

impl RemoteStatus {
    fn stopped() -> Self {
        Self {
            running: false,
            mode: None,
            origin: None,
            port: None,
            pending_devices: 0,
            approved_devices: 0,
            connected_sockets: 0,
            error: None,
        }
    }
}

#[derive(Debug, Clone)]
struct DeviceRecord {
    request_id: String,
    name: String,
    status: DeviceStatus,
    created_at: Instant,
    created_at_ms: u64,
    terminal_at: Option<Instant>,
    command_times: VecDeque<Instant>,
}

#[derive(Debug, Clone)]
struct InvitationRecord {
    hash: [u8; 32],
    code_hash: [u8; 32],
    expires_at: Instant,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CommandKey {
    device_id: String,
    command_id: String,
}

#[derive(Debug, Clone)]
struct CommandRecord {
    fingerprint: String,
    result: CommandResult,
    completed_at: Option<Instant>,
}

#[derive(Debug, Default)]
struct Registry {
    devices: HashMap<[u8; 32], DeviceRecord>,
    invitation: Option<InvitationRecord>,
    pair_attempts: VecDeque<Instant>,
    commands: HashMap<CommandKey, CommandRecord>,
}

impl Registry {
    fn prune(&mut self, now: Instant, now_ms: u64, limits: &Limits) {
        self.devices.retain(|_, d| now_ms >= d.created_at_ms && now_ms - d.created_at_ms < SESSION_MS);
        self.pair_attempts
            .retain(|attempt| now.duration_since(*attempt) <= limits.pair_window);

        if let Some(invitation) = &self.invitation {
            if now >= invitation.expires_at {
                self.invitation = None;
            }
        }

        for device in self.devices.values_mut() {
            if device.status == DeviceStatus::Pending
                && now.duration_since(device.created_at) > limits.pending_ttl
            {
                device.status = DeviceStatus::Expired;
                device.terminal_at = Some(now);
            }
        }

        let mut expired = Vec::new();
        for (hash, device) in &self.devices {
            if let Some(terminal_at) = device.terminal_at {
                if now.duration_since(terminal_at) > limits.pending_ttl {
                    expired.push(*hash);
                }
            }
        }
        for hash in expired {
            self.devices.remove(&hash);
        }

        self.commands.retain(|_, record| {
            record
                .completed_at
                .map(|completed| now.duration_since(completed) <= limits.command_ttl)
                .unwrap_or(true)
        });
    }

    fn count_status(&self, status: DeviceStatus) -> usize {
        self.devices
            .values()
            .filter(|device| device.status == status)
            .count()
    }

    fn find_by_request_id(&self, request_id: &str) -> Option<[u8; 32]> {
        self.devices
            .iter()
            .find(|(_, device)| device.request_id == request_id)
            .map(|(hash, _)| *hash)
    }

    fn view(device: &DeviceRecord) -> DeviceView {
        DeviceView {
            request_id: device.request_id.clone(),
            name: device.name.clone(),
            status: device.status,
            created_at_ms: device.created_at_ms,
        }
    }
}

struct AuthDevice {
    hash: [u8; 32],
    record: DeviceRecord,
}

struct Inner {
    origin: String,
    mode: ConnectionMode,
    allowed_hosts: Vec<String>,
    port: u16,
    deck: Arc<DeckStore>,
    actions: Arc<ActionDispatcher>,
    assets: Arc<dyn AssetProvider>,
    clock: Arc<dyn Clock>,
    limits: Limits,
    themes: Option<Arc<ThemeStore>>,
    theme_settings: Arc<crate::theme_settings::ThemeSettingsState>,
    registry: Mutex<Registry>,
    trust: Arc<Mutex<TrustStore>>,
    shutdown: broadcast::Sender<()>,
    revoke: broadcast::Sender<String>,
    command_slots: Arc<Semaphore>,
    socket_slots: Arc<Semaphore>,
    /// Bounds theme resource preparation; released before the response body is sent.
    resource_slots: Arc<Semaphore>,
    connected_sockets: AtomicUsize,
    stopped: AtomicBool,
}

impl Inner {
    async fn authenticate(&self, headers: &HeaderMap) -> Result<AuthDevice, ApiError> {
        if self.stopped.load(Ordering::SeqCst) { return Err(ApiError::unauthorized("The phone service is paused. Check desktop Settings.")); }
        let token = cookie_token(headers)
            .ok_or_else(|| ApiError::unauthorized("A valid device cookie is required."))?;
        let hash = hash_token(&token);
        let now = self.clock.now();
        let mut registry = self.registry.lock().await;
        registry.prune(now, self.clock.now_ms(), &self.limits);
        match registry.devices.get(&hash) {
            Some(device) if device.status == DeviceStatus::Approved => Ok(AuthDevice {
                hash,
                record: device.clone(),
            }),
            Some(device) if device.status == DeviceStatus::Pending => Err(ApiError::forbidden(
                "This device is waiting for desktop approval.",
            )),
            Some(device)
                if matches!(device.status, DeviceStatus::Denied | DeviceStatus::Expired) =>
            {
                Err(ApiError::forbidden("This device request was not approved."))
            }
            Some(_) => Err(ApiError::unauthorized(
                "This device credential is no longer valid.",
            )),
            None => Err(ApiError::unauthorized(
                "This device credential is no longer valid.",
            )),
        }
    }

    async fn is_approved(&self, hash: &[u8; 32]) -> bool {
        if self.stopped.load(Ordering::SeqCst) { return false; }
        let now = self.clock.now();
        let mut registry = self.registry.lock().await;
        registry.prune(now, self.clock.now_ms(), &self.limits);
        registry
            .devices
            .get(hash)
            .map(|device| device.status == DeviceStatus::Approved)
            .unwrap_or(false)
    }

    fn check_host(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        let host = single_header(headers, header::HOST)
            .ok_or_else(|| ApiError::bad_request("A single valid Host header is required."))?;
        if self
            .allowed_hosts
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(host))
        {
            Ok(())
        } else {
            Err(ApiError::bad_request("The Host header is not allowed."))
        }
    }

    fn check_origin(&self, headers: &HeaderMap) -> Result<(), ApiError> {
        let origin = single_header(headers, header::ORIGIN)
            .ok_or_else(|| ApiError::forbidden("A matching Origin header is required."))?;
        if origin == self.origin {
            Ok(())
        } else {
            Err(ApiError::forbidden("The Origin header is not allowed."))
        }
    }
}

/// A running service. Dropping it without `stop` detaches the server task.
pub struct RunningService {
    inner: Arc<Inner>,
    handle: Mutex<Option<tokio::task::JoinHandle<()>>>,
}

impl RunningService {
    pub fn port(&self) -> u16 {
        self.inner.port
    }

    pub async fn status(&self) -> RemoteStatus {
        let now = self.inner.clock.now();
        let mut registry = self.inner.registry.lock().await;
        registry.prune(now, self.inner.clock.now_ms(), &self.inner.limits);
        RemoteStatus {
            running: true,
            mode: Some(self.inner.mode),
            origin: Some(self.inner.origin.clone()),
            port: Some(self.inner.port),
            pending_devices: registry.count_status(DeviceStatus::Pending),
            approved_devices: registry.count_status(DeviceStatus::Approved),
            connected_sockets: self.inner.connected_sockets.load(Ordering::Relaxed),
            error: self.inner.stopped.load(Ordering::SeqCst).then(|| "Revoke was not saved. Phone access is paused only until zDeck restarts; restarting may restore this phone's access. Repair app-data permissions and retry Revoke before restarting.".into()),
        }
    }

    pub async fn create_invitation(&self) -> Result<InvitationView, RemoteError> {
        if self.inner.stopped.load(Ordering::SeqCst) {
            return Err(RemoteError::Unavailable { message: "Phone access is paused. Resolve the storage warning, then Stop and Start before pairing.".into() });
        }
        let now = self.inner.clock.now();
        let mut registry = self.inner.registry.lock().await;
        registry.prune(now, self.inner.clock.now_ms(), &self.inner.limits);
        if let Some(invitation) = &registry.invitation {
            if now < invitation.expires_at {
                return Err(RemoteError::Conflict {
                    message: "An invitation is already active.".to_string(),
                });
            }
        }
        let invitation = random_hex(32).map_err(|_| RemoteError::internal())?;
        let code = random_pairing_code().map_err(|_| RemoteError::internal())?;
        let expires_at = now + self.inner.limits.invitation_ttl;
        let expires_at_ms =
            self.inner.clock.now_ms() + self.inner.limits.invitation_ttl.as_millis() as u64;
        registry.invitation = Some(InvitationRecord {
            hash: hash_token(&invitation),
            code_hash: hash_token(&code),
            expires_at,
        });
        Ok(InvitationView {
            url: format!("{}/#/pair?invite={invitation}", self.inner.origin),
            invitation,
            code,
            expires_at_ms,
        })
    }

    pub async fn list_devices(&self) -> Result<Vec<DeviceView>, RemoteError> {
        let now = self.inner.clock.now();
        let mut registry = self.inner.registry.lock().await;
        registry.prune(now, self.inner.clock.now_ms(), &self.inner.limits);
        let mut devices: Vec<_> = registry
            .devices
            .values()
            .filter(|device| {
                matches!(
                    device.status,
                    DeviceStatus::Pending | DeviceStatus::Approved
                )
            })
            .map(Registry::view)
            .collect();
        devices.sort_by_key(|device| device.created_at_ms);
        Ok(devices)
    }

    pub async fn approve_device(&self, request_id: &str) -> Result<DeviceView, RemoteError> {
        let now = self.inner.clock.now();
        let mut registry = self.inner.registry.lock().await;
        registry.prune(now, self.inner.clock.now_ms(), &self.inner.limits);
        let hash =
            registry
                .find_by_request_id(request_id)
                .ok_or_else(|| RemoteError::NotFound {
                    message: "The device request was not found.".to_string(),
                })?;
        if registry.count_status(DeviceStatus::Approved) >= self.inner.limits.max_approved {
            return Err(RemoteError::Conflict {
                message: "The approved device limit is reached.".to_string(),
            });
        }
        let device = registry
            .devices
            .get_mut(&hash)
            .ok_or_else(|| RemoteError::NotFound {
                message: "The device request was not found.".to_string(),
            })?;
        if device.status != DeviceStatus::Pending {
            return Err(RemoteError::Conflict {
                message: "The device request is not pending.".to_string(),
            });
        }
        let mut trust = self.inner.trust.lock().await;
        let mut saved = trust.state.clone()?;
        saved.approved.retain(|d| self.inner.clock.now_ms().saturating_sub(d.created_at_ms) < SESSION_MS);
        saved.approved.push(SavedDevice { hash, request_id: device.request_id.clone(), name: device.name.clone(), created_at_ms: device.created_at_ms });
        trust.save(saved)?;
        device.status = DeviceStatus::Approved;
        device.terminal_at = None;
        Ok(Registry::view(device))
    }

    pub async fn deny_device(&self, request_id: &str) -> Result<DeviceView, RemoteError> {
        let now = self.inner.clock.now();
        let mut registry = self.inner.registry.lock().await;
        registry.prune(now, self.inner.clock.now_ms(), &self.inner.limits);
        let hash =
            registry
                .find_by_request_id(request_id)
                .ok_or_else(|| RemoteError::NotFound {
                    message: "The device request was not found.".to_string(),
                })?;
        let device = registry
            .devices
            .get_mut(&hash)
            .ok_or_else(|| RemoteError::NotFound {
                message: "The device request was not found.".to_string(),
            })?;
        if device.status != DeviceStatus::Pending {
            return Err(RemoteError::Conflict {
                message: "The device request is not pending.".to_string(),
            });
        }
        device.status = DeviceStatus::Denied;
        device.terminal_at = Some(now);
        Ok(Registry::view(device))
    }

    pub async fn revoke_device(&self, request_id: &str) -> Result<DeviceView, RemoteError> {
        let now = self.inner.clock.now();
        let mut registry = self.inner.registry.lock().await;
        registry.prune(now, self.inner.clock.now_ms(), &self.inner.limits);
        let hash =
            registry
                .find_by_request_id(request_id)
                .ok_or_else(|| RemoteError::NotFound {
                    message: "The device was not found.".to_string(),
                })?;
        let device = registry
            .devices
            .get_mut(&hash)
            .ok_or_else(|| RemoteError::NotFound {
                message: "The device was not found.".to_string(),
            })?;
        if device.status != DeviceStatus::Approved {
            return Err(RemoteError::Conflict {
                message: "The device is not approved.".to_string(),
            });
        }
        let mut trust = self.inner.trust.lock().await;
        let mut saved = trust.state.clone()?;
        saved.approved.retain(|d| d.hash != hash);
        if let Err(error) = trust.save(saved) {
            // Pause all access on uncertain durable revocation; never claim success.
            self.inner.stopped.store(true, Ordering::SeqCst);
            for record in registry.devices.values() {
                let _ = self.inner.revoke.send(record.request_id.clone());
            }
            return Err(error);
        }
        device.status = DeviceStatus::Revoked;
        device.terminal_at = Some(now);
        let request_id = device.request_id.clone();
        let view = Registry::view(device);
        drop(registry);
        let _ = self.inner.revoke.send(request_id);
        Ok(view)
    }

    pub async fn stop(&self) {
        self.inner.stopped.store(true, Ordering::SeqCst);
        let _ = self.inner.shutdown.send(());
        {
            let mut registry = self.inner.registry.lock().await;
            *registry = Registry::default();
        }
        let mut handle = self.handle.lock().await;
        if let Some(mut handle) = handle.take() {
            if tokio::time::timeout(Duration::from_secs(3), &mut handle)
                .await
                .is_err()
            {
                handle.abort();
            }
        }
        // Give upgraded sockets a moment to observe the shutdown broadcast and
        // close. The registry is already cleared, so this is only connection cleanup.
        let deadline = Instant::now() + Duration::from_secs(2);
        while self.inner.connected_sockets.load(Ordering::Relaxed) > 0 && Instant::now() < deadline
        {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }
}

/// Native-owned admin handle. It is not exposed over HTTP.
#[derive(Default)]
pub struct RemoteAdmin {
    running: Mutex<Option<RunningService>>,
    trust: Arc<Mutex<TrustStore>>,
    startup_error: Mutex<Option<String>>,
}

impl RemoteAdmin {
    /// A failed path/load remains fail-closed until the user repairs storage and relaunches.
    pub fn persistent(directory: Option<std::path::PathBuf>) -> Self {
        let trust = match directory {
            Some(directory) => TrustStore::open(directory.join(persistence::FILE_NAME)),
            None => { let mut store = TrustStore::default(); store.state = Err(persistence::storage_error()); store },
        };
        let error = trust.state.as_ref().err().map(|_| "Phone settings could not be restored. Check app-data permissions and remote.v1.json; back up an invalid file before repairing or moving it, then restart zDeck.".into());
        Self { running: Mutex::new(None), trust: Arc::new(Mutex::new(trust)), startup_error: Mutex::new(error) }
    }

    /// Called once by native setup, never by polling or a retry loop.
    pub async fn restore(&self, mut config: ServiceConfig) {
        let saved = self.trust.lock().await.state.clone();
        if let Ok(saved) = saved {
            if saved.enabled {
                if let Some(origin) = saved.origin {
                    config.origin = origin;
                    config.mode = saved.mode;
                    if let Err(error) = self.start(config).await {
                        let message = match error {
                            RemoteError::Bind { message } | RemoteError::Unavailable { message } => message,
                            _ => "Phone service could not be restored. Check the saved address and app-data permissions, then use Start in Settings.".into(),
                        };
                        *self.startup_error.lock().await = Some(message);
                    }
                }
            }
        }
    }

    /// Explicit tray start uses the last successfully saved native configuration.
    pub async fn start_saved(&self, mut config: ServiceConfig) -> Result<RemoteStatus, RemoteError> {
        let saved = self.trust.lock().await.state.clone()?;
        config.origin = saved.origin.ok_or_else(|| RemoteError::Unavailable {
            message: "Set up the local service connection in Settings before starting it from the tray.".into(),
        })?;
        config.mode = saved.mode;
        self.start(config).await
    }

    /// Application exit preserves the user's auto-start preference.
    pub async fn shutdown(&self) {
        if let Some(service) = self.running.lock().await.take() {
            service.stop().await;
        }
    }

    pub async fn start(&self, config: ServiceConfig) -> Result<RemoteStatus, RemoteError> {
        let mut running = self.running.lock().await;
        if running.is_some() {
            return Err(RemoteError::already_running());
        }
        let service = start_with_trust(config, self.trust.clone()).await?;
        let mut trust = self.trust.lock().await;
        let mut saved = trust.state.clone()?;
        saved.enabled = true;
        if let Err(error) = trust.save(saved) {
            service.stop().await;
            return Err(error);
        }
        *self.startup_error.lock().await = None;
        let status = service.status().await;
        *running = Some(service);
        Ok(status)
    }

    pub async fn stop(&self) -> RemoteStatus {
        let mut running = self.running.lock().await;
        if let Some(service) = running.take() {
            service.stop().await;
        }
        let result = {
            let mut trust = self.trust.lock().await;
            match trust.state.clone() {
                Ok(mut state) => { state.enabled = false; trust.save(state) },
                Err(error) => Err(error),
            }
        };
        let mut status = RemoteStatus::stopped();
        if result.is_err() {
            status.error = Some("Service paused, but auto-start could not be disabled. Check app-data permissions and remote.v1.json before relaunching.".into());
            *self.startup_error.lock().await = status.error.clone();
        } else { *self.startup_error.lock().await = None; }
        status
    }

    pub async fn status(&self) -> RemoteStatus {
        let running = self.running.lock().await;
        match running.as_ref() {
            Some(service) => service.status().await,
            None => {
                let mut status = RemoteStatus::stopped();
                status.error = self.startup_error.lock().await.clone();
                status
            },
        }
    }

    pub async fn create_invitation(&self) -> Result<InvitationView, RemoteError> {
        let running = self.running.lock().await;
        running
            .as_ref()
            .ok_or_else(RemoteError::not_running)?
            .create_invitation()
            .await
    }

    pub async fn list_devices(&self) -> Result<Vec<DeviceView>, RemoteError> {
        let running = self.running.lock().await;
        running
            .as_ref()
            .ok_or_else(RemoteError::not_running)?
            .list_devices()
            .await
    }

    pub async fn approve_device(&self, request_id: &str) -> Result<DeviceView, RemoteError> {
        let running = self.running.lock().await;
        running
            .as_ref()
            .ok_or_else(RemoteError::not_running)?
            .approve_device(request_id)
            .await
    }

    pub async fn deny_device(&self, request_id: &str) -> Result<DeviceView, RemoteError> {
        let running = self.running.lock().await;
        running
            .as_ref()
            .ok_or_else(RemoteError::not_running)?
            .deny_device(request_id)
            .await
    }

    pub async fn revoke_device(&self, request_id: &str) -> Result<DeviceView, RemoteError> {
        let running = self.running.lock().await;
        running
            .as_ref()
            .ok_or_else(RemoteError::not_running)?
            .revoke_device(request_id)
            .await
    }
}

/// Start the listener. The caller owns the returned service and must stop it.
pub async fn start(config: ServiceConfig) -> Result<RunningService, RemoteError> {
    start_with_trust(config, Arc::new(Mutex::new(TrustStore::default()))).await
}

async fn start_with_trust(config: ServiceConfig, trust: Arc<Mutex<TrustStore>>) -> Result<RunningService, RemoteError> {
    let origin_url = validate_origin(&config.origin, config.mode)?;
    // URL's origin serializer preserves non-default ports and IPv6 brackets,
    // lowercases DNS, and removes only the equivalent default HTTPS port.
    let origin = origin_url.origin().ascii_serialization();
    let listener = bind_loopback(config.port).await?;
    let port = listener
        .local_addr()
        .map_err(|_| RemoteError::bind())?
        .port();
    let mut registry = Registry::default();
    {
        let mut store = trust.lock().await;
        let mut saved = store.state.clone()?;
        if saved.origin.as_deref() != Some(&origin) || saved.mode != config.mode {
            saved.approved.clear();
            saved.origin = Some(origin.clone());
            saved.mode = config.mode;
            saved.enabled = false;
            store.save(saved.clone())?;
        }
        for device in saved.approved {
            let now_ms = config.clock.now_ms();
            if now_ms < device.created_at_ms || now_ms - device.created_at_ms >= SESSION_MS { continue; }
            registry.devices.insert(device.hash, DeviceRecord {
                request_id: device.request_id, name: device.name, status: DeviceStatus::Approved,
                created_at: config.clock.now(), created_at_ms: device.created_at_ms,
                terminal_at: None, command_times: VecDeque::new(),
            });
        }
    }
    let allowed_hosts = allowed_hosts(&origin_url, port);
    let (shutdown, _) = broadcast::channel(8);
    let (revoke, _) = broadcast::channel(64);
    let inner = Arc::new(Inner {
        origin,
        mode: config.mode,
        allowed_hosts,
        port,
        deck: config.deck,
        actions: config.actions,
        assets: config.assets,
        clock: config.clock,
        limits: config.limits,
        themes: config.themes,
        theme_settings: config.theme_settings,
        registry: Mutex::new(registry),
        trust,
        shutdown,
        revoke,
        command_slots: Arc::new(Semaphore::new(config.limits.max_inflight_commands)),
        socket_slots: Arc::new(Semaphore::new(config.limits.max_sockets)),
        resource_slots: Arc::new(Semaphore::new(2)),
        connected_sockets: AtomicUsize::new(0),
        stopped: AtomicBool::new(false),
    });

    let router = router(Arc::clone(&inner));
    let shutdown = inner.shutdown.clone();
    let handle = tokio::spawn(async move {
        let mut shutdown = shutdown.subscribe();
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = shutdown.recv().await;
            })
            .await;
    });

    Ok(RunningService {
        inner,
        handle: Mutex::new(Some(handle)),
    })
}

async fn bind_loopback(port: u16) -> Result<TcpListener, RemoteError> {
    TcpListener::bind(("127.0.0.1", port)).await.map_err(|_| RemoteError::bind())
}

#[cfg(test)]
mod transport_tests {
    #[tokio::test]
    async fn listener_is_ipv4_loopback_not_a_lan_or_wildcard_bind() {
        let listener = super::bind_loopback(0).await.unwrap();
        let address = listener.local_addr().unwrap();
        assert_eq!(address.ip(), std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST));
        assert_ne!(address.port(), 0);
    }
}

fn validate_origin(value: &str, mode: ConnectionMode) -> Result<Url, RemoteError> {
    let bad = || RemoteError::invalid_origin(mode);
    // Reject URL parser repairs/aliases before parsing: whitespace, escapes,
    // userinfo, backslashes, Unicode/IDNA input, normalized paths and empty ports.
    if value.len() > 2048 || !value.is_ascii()
        || !value.get(..8).is_some_and(|s| s.eq_ignore_ascii_case("https://")) {
        return Err(bad());
    }
    let rest = &value[8..];
    let authority = rest.strip_suffix('/').unwrap_or(rest);
    if authority.is_empty() || !authority.bytes().all(|b| b.is_ascii_alphanumeric() || b"-.[]:".contains(&b)) {
        return Err(bad());
    }
    let (raw_host, raw_port) = if authority.starts_with('[') {
        let end = authority.find(']').ok_or_else(bad)?;
        let suffix = &authority[end + 1..];
        (&authority[..=end], if suffix.is_empty() { None } else { Some(suffix.strip_prefix(':').ok_or_else(bad)?) })
    } else {
        let mut parts = authority.split(':');
        let host = parts.next().ok_or_else(bad)?;
        let port = parts.next();
        if parts.next().is_some() { return Err(bad()); }
        (host, port)
    };
    if let Some(port) = raw_port {
        if port.is_empty() || (port.len() > 1 && port.starts_with('0'))
            || !port.bytes().all(|b| b.is_ascii_digit())
            || !port.parse::<u16>().is_ok_and(|p| p != 0) { return Err(bad()); }
    }
    let url = Url::parse(value).map_err(|_| bad())?;
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some()
        || url.path() != "/" || url.query().is_some() || url.fragment().is_some()
        || (mode == ConnectionMode::Tailscale && url.port().is_some()) {
        return Err(bad());
    }
    let allowed = match url.host() {
        Some(url::Host::Ipv4(ip)) => mode == ConnectionMode::LocalHttps && ip.is_private()
            && raw_host == ip.to_string(), // No octal, shorthand, hex or integer IPv4 aliases.
        Some(url::Host::Ipv6(ip)) => mode == ConnectionMode::LocalHttps
            && ((ip.segments()[0] & 0xfe00) == 0xfc00 || (ip.segments()[0] & 0xffc0) == 0xfe80),
        Some(url::Host::Domain(host)) => {
            let valid_dns = host.len() <= 253 && raw_host.eq_ignore_ascii_case(host)
                && host.split('.').all(|label| !label.is_empty() && label.len() <= 63
                    && label.as_bytes()[0].is_ascii_alphanumeric()
                    && label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
                    && label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    && label != "localhost");
            valid_dns && match mode {
                ConnectionMode::Tailscale => host.ends_with(".ts.net"),
                ConnectionMode::LocalHttps => [".local", ".lan", ".home.arpa"].iter().any(|suffix| host.ends_with(suffix)),
            }
        }
        None => false,
    };
    if !allowed { return Err(bad()); }
    Ok(url)
}

fn allowed_hosts(url: &Url, port: u16) -> Vec<String> {
    let origin = url.origin().ascii_serialization();
    let authority = origin.strip_prefix("https://").expect("validated HTTPS origin");
    let mut hosts = vec![authority.to_string(), format!("127.0.0.1:{port}")];
    if url.port().is_none() { hosts.push(format!("{authority}:443")); }
    hosts
}

fn router(inner: Arc<Inner>) -> Router {
    let body_limit = inner.limits.max_body_bytes;
    Router::new()
        .route("/api/v1/pair", post(pair))
        .route("/api/v1/pair/status", get(pair_status))
        .route("/api/v1/state", get(state))
        .route("/api/v1/readings/{id}", get(refresh_reading))
        .route("/api/v1/events", get(events))
        .route("/api/v1/commands", post(command))
        .route("/api/v1/commands/{id}", get(command_result))
        .route(
            "/api/v1/theme-resources/{id}/{version}/{digest}/{validator}/{descriptor}/descriptor",
            get(theme_resource_descriptor).head(theme_resource_method_not_allowed),
        )
        .route(
            "/api/v1/theme-resources/{id}/{version}/{digest}/{validator}/{descriptor}/assets/{key}",
            get(theme_resource_asset).head(theme_resource_method_not_allowed),
        )
        .fallback(fallback)
        .layer(DefaultBodyLimit::max(body_limit))
        .layer(middleware::from_fn_with_state(inner.clone(), guard))
        .with_state(inner)
}

async fn guard(State(inner): State<Arc<Inner>>, request: Request, next: Next) -> Response {
    let api = request.uri().path().starts_with("/api/");
    let decorate = |mut response: Response| {
        response.headers_mut().insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        response.headers_mut().insert(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        );
        if api {
            response
                .headers_mut()
                .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            response.headers_mut().insert(
                header::HeaderName::from_static("cross-origin-resource-policy"),
                HeaderValue::from_static("same-origin"),
            );
            response
                .headers_mut()
                .insert(header::VARY, HeaderValue::from_static("Cookie"));
        }
        response
    };
    if api && inner.stopped.load(Ordering::SeqCst) {
        return decorate(
            ApiError::unavailable("The private phone service is stopping.").into_response(),
        );
    }
    if let Err(error) = inner.check_host(request.headers()) {
        return decorate(error.into_response());
    }
    decorate(next.run(request).await)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct PairRequest {
    invitation: String,
    name: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CommandRequest {
    id: String,
    revision: u64,
    control_id: String,
    #[serde(default, deserialize_with = "command_value")]
    value: Option<f64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CommandFingerprint<'a> {
    id: &'a str,
    control_id: &'a str,
    value: Option<f64>,
}

async fn pair(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    request: Request,
) -> Result<Response, ApiError> {
    inner.check_origin(&headers)?;
    let request: PairRequest = read_json(inner.as_ref(), request).await?;
    validate_pair_request(&request)?;
    let now = inner.clock.now();
    let mut registry = inner.registry.lock().await;
    registry.prune(now, inner.clock.now_ms(), &inner.limits);
    if registry.pair_attempts.len() >= inner.limits.max_pair_attempts {
        return Err(ApiError::too_many_requests(
            "Too many pairing attempts. Try again later.",
        ));
    }
    registry.pair_attempts.push_back(now);
    if registry.count_status(DeviceStatus::Pending) >= inner.limits.max_pending
        || registry.devices.len() >= inner.limits.max_devices
    {
        return Err(ApiError::too_many_requests(
            "The device registry is full. Try again later.",
        ));
    }
    let invitation = registry
        .invitation
        .as_ref()
        .ok_or_else(|| ApiError::forbidden("The invitation is invalid or expired."))?;
    let submitted = normalized_pairing_code(&request.invitation)
        .unwrap_or_else(|| request.invitation.clone());
    let submitted_hash = hash_token(&submitted);
    if now >= invitation.expires_at
        || (invitation.hash != submitted_hash && invitation.code_hash != submitted_hash)
    {
        return Err(ApiError::forbidden("The invitation is invalid or expired."));
    }
    registry.invitation = None;

    let token = random_hex(32).map_err(|_| ApiError::internal())?;
    let request_id = random_hex(16).map_err(|_| ApiError::internal())?;
    let device = DeviceRecord {
        request_id: request_id.clone(),
        name: request.name.trim().to_string(),
        status: DeviceStatus::Pending,
        created_at: now,
        created_at_ms: inner.clock.now_ms(),
        terminal_at: None,
        command_times: VecDeque::new(),
    };
    registry.devices.insert(hash_token(&token), device);
    drop(registry);

    let mut response = json_response(
        StatusCode::OK,
        &json!({ "requestId": request_id, "status": "pending" }),
    );
    let cookie = format!("{COOKIE_NAME}={token}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age={SESSION_SECONDS}");
    response.headers_mut().insert(
        header::SET_COOKIE,
        HeaderValue::from_str(&cookie).map_err(|_| ApiError::internal())?,
    );
    Ok(response)
}

async fn pair_status(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let token = cookie_token(&headers)
        .ok_or_else(|| ApiError::unauthorized("A valid device cookie is required."))?;
    let hash = hash_token(&token);
    let now = inner.clock.now();
    let mut registry = inner.registry.lock().await;
    registry.prune(now, inner.clock.now_ms(), &inner.limits);
    let device = registry
        .devices
        .get(&hash)
        .ok_or_else(|| ApiError::unauthorized("This device credential is no longer valid."))?;
    Ok(json_response(
        StatusCode::OK,
        &json!({ "requestId": device.request_id, "status": device.status }),
    ))
}

/// Bound on the serialized legacy JSON/archive definitions sent to a phone.
const MAX_EXTERNAL_THEMES_BYTES: usize = 128 * 1024;
/// Bound on the serialized prepared hints. Each hint is two short references.
const MAX_PREPARED_THEMES_BYTES: usize = 16 * 1024;
/// Bound on both optional appearance arrays together: 128 KiB + 16 KiB.
const MAX_APPEARANCE_BYTES: usize = 144 * 1024;
/// The catalog itself holds at most 16 packages, so never resolve more references.
const MAX_APPEARANCE_REFERENCES: usize = 16;
const THEME_UNAVAILABLE: &str = "A referenced theme is not installed on this desktop. Reinstall it in zDeck or choose a built-in theme.";
const THEME_CATALOG_ERROR: &str = "Installed themes could not be read on this desktop. Reinstall the referenced theme in zDeck or choose a built-in theme.";
const THEME_TOO_LARGE: &str = "Referenced theme definitions are too large to send to this device. Remove unused themes in zDeck or choose a built-in theme.";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalThemeDefinition {
    pub reference: CustomThemeReference,
    pub source: String,
}

/// One ready schema-3 package: reference plus the exact native descriptor hint. No CSS, package,
/// URL or archive bytes travel here; the phone fetches those through the resource routes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedThemeHint {
    pub reference: CustomThemeReference,
    pub descriptor_hint: crate::theme_store::ThemeDescriptorHint,
}

#[derive(Debug, Clone, Default)]
pub struct AppearanceSnapshot {
    pub external_themes: Vec<ExternalThemeDefinition>,
    pub prepared_themes: Vec<PreparedThemeHint>,
    pub theme_error: Option<&'static str>,
}

impl AppearanceSnapshot {
    fn unavailable(message: &'static str) -> Self {
        Self { external_themes: Vec::new(), prepared_themes: Vec::new(), theme_error: Some(message) }
    }

    /// Merge only appearance fields; the deck and revision stay untouched.
    fn merge_into(&self, payload: &mut serde_json::Value, max_bytes: usize) {
        payload["externalThemes"] = serde_json::to_value(&self.external_themes)
            .unwrap_or_else(|_| serde_json::Value::Array(Vec::new()));
        payload["preparedThemes"] = serde_json::to_value(&self.prepared_themes)
            .unwrap_or_else(|_| serde_json::Value::Array(Vec::new()));
        if let Some(error) = self.theme_error {
            payload["themeError"] = serde_json::Value::String(error.into());
        }
        // Optional appearance data must not disconnect a phone whose deck already fits.
        if (!self.external_themes.is_empty() || !self.prepared_themes.is_empty())
            && serde_json::to_vec(payload).map_or(true, |bytes| bytes.len() > max_bytes)
        {
            payload["externalThemes"] = serde_json::json!([]);
            payload["preparedThemes"] = serde_json::json!([]);
            payload["themeError"] = THEME_TOO_LARGE.into();
        }
    }
}

/// Keep the stronger sanitized error if rows disagree: catalog failure wins over a missing theme.
fn note_theme_error(error: &mut Option<&'static str>, next: &'static str) {
    if *error != Some(THEME_CATALOG_ERROR) {
        *error = Some(next);
    }
}

/// Referenced deck and section themes only; Trash never leaves the desktop.
fn referenced_themes(deck: &Deck) -> Vec<&CustomThemeReference> {
    let mut references: Vec<&CustomThemeReference> = deck.custom_theme.iter().collect();
    for page in &deck.pages {
        references.extend(page.sections.iter().filter_map(|section| section.custom_theme.as_ref()));
    }
    references
}

/// One collector for every authenticated snapshot so GET, refresh and sockets agree.
///
/// A corrupt catalog is a typed error with no fake empty success. A single bad row only reports
/// its own sanitized error; every other ready row is still delivered.
pub(crate) async fn appearance_snapshot(
    themes: Option<&ThemeStore>,
    deck: &Deck,
) -> AppearanceSnapshot {
    let mut references: Vec<CustomThemeReference> = Vec::new();
    let mut error = None;
    for reference in referenced_themes(deck) {
        if references.iter().any(|known| known == reference) {
            continue;
        }
        if references.len() >= MAX_APPEARANCE_REFERENCES {
            note_theme_error(&mut error, THEME_UNAVAILABLE);
            break;
        }
        references.push(reference.clone());
    }
    if references.is_empty() {
        return AppearanceSnapshot::default();
    }
    let Some(store) = themes else {
        return AppearanceSnapshot::unavailable(THEME_UNAVAILABLE);
    };
    let summary = match store.catalog_summary().await {
        Ok(summary) => summary,
        Err(_) => return AppearanceSnapshot::unavailable(THEME_CATALOG_ERROR),
    };
    let mut external_themes: Vec<ExternalThemeDefinition> = Vec::new();
    let mut prepared_themes: Vec<PreparedThemeHint> = Vec::new();
    for reference in &references {
        let Some(row) = summary.themes.iter().find(|row| row.reference == *reference) else {
            note_theme_error(&mut error, THEME_UNAVAILABLE);
            continue;
        };
        if row.availability != crate::theme_store::ThemeAvailability::Ready {
            note_theme_error(&mut error, THEME_UNAVAILABLE);
            continue;
        }
        if let Some(descriptor_hint) = &row.descriptor_hint {
            prepared_themes.push(PreparedThemeHint {
                reference: reference.clone(),
                descriptor_hint: descriptor_hint.clone(),
            });
            continue;
        }
        match store.read_legacy_source(reference).await {
            Ok(theme) => external_themes.push(ExternalThemeDefinition {
                reference: reference.clone(),
                source: theme.source,
            }),
            Err(crate::theme_store::ThemeStoreError::NotFound { .. }) => {
                note_theme_error(&mut error, THEME_UNAVAILABLE)
            }
            Err(_) => note_theme_error(&mut error, THEME_CATALOG_ERROR),
        }
    }
    if external_themes.is_empty() && prepared_themes.is_empty() {
        return AppearanceSnapshot::unavailable(error.unwrap_or(THEME_UNAVAILABLE));
    }
    let within_budget = serde_json::to_vec(&external_themes)
        .is_ok_and(|bytes| bytes.len() <= MAX_EXTERNAL_THEMES_BYTES)
        && serde_json::to_vec(&prepared_themes)
            .is_ok_and(|bytes| bytes.len() <= MAX_PREPARED_THEMES_BYTES)
        && serde_json::to_vec(&json!({ "externalThemes": &external_themes, "preparedThemes": &prepared_themes }))
            .is_ok_and(|bytes| bytes.len() <= MAX_APPEARANCE_BYTES);
    if !within_budget {
        return AppearanceSnapshot::unavailable(THEME_TOO_LARGE);
    }
    AppearanceSnapshot { external_themes, prepared_themes, theme_error: error }
}

#[cfg(test)]
mod theme_payload_tests {
    use super::*;
    use crate::deck::{default_deck, Theme};

    #[test]
    fn snapshot_budget_counts_generic_settings_and_never_drops_choices() {
        let preferences = serde_json::json!({"values":{"builtin:subway":{"appearance":"match"}},"appAppearance":"dark"});
        let mut payload = json!({"deck":"kept", "themeSettings": preferences});
        let budget = serde_json::to_vec(&payload).unwrap().len() + 100;
        let appearance = AppearanceSnapshot { external_themes: vec![ExternalThemeDefinition {
            reference: CustomThemeReference { id: "third-party".into(), version: "1.0.0".into(), digest: "a".repeat(64) },
            source: "x".repeat(300),
        }], ..Default::default() };
        appearance.merge_into(&mut payload, budget);
        assert_eq!(payload["themeSettings"], preferences);
        assert_eq!(payload["externalThemes"], json!([]));
        assert_eq!(payload["themeError"], THEME_TOO_LARGE);
    }

    #[test]
    fn prepared_only_overflow_clears_both_appearance_arrays() {
        let prepared = crate::theme_store::prepared_fixture();
        let mut payload = json!({"deck": "kept", "plugins": "x".repeat(4096 - 300)});
        let appearance = AppearanceSnapshot {
            external_themes: Vec::new(),
            prepared_themes: vec![PreparedThemeHint {
                reference: prepared.descriptor.reference.clone(),
                descriptor_hint: crate::theme_store::ThemeDescriptorHint {
                    validator_version: prepared.descriptor.validator_version.to_string(),
                    descriptor_digest: prepared.descriptor_digest.clone(),
                    descriptor_bytes: prepared.descriptor_bytes.len(),
                },
            }],
            theme_error: None,
        };
        appearance.merge_into(&mut payload, 4096);
        assert_eq!(payload["externalThemes"], json!([]));
        assert_eq!(payload["preparedThemes"], json!([]));
        assert_eq!(payload["themeError"], THEME_TOO_LARGE);
        assert_eq!(payload["deck"], "kept");
        assert!(serde_json::to_vec(&payload).unwrap().len() <= 4096);
    }

    #[tokio::test]
    async fn snapshot_delivers_prepared_hints_and_legacy_sources_without_archive_bytes() {
        use crate::deck::default_deck;
        use crate::theme_store::{prepared_fixture, ThemeStore};
        let path = std::env::temp_dir().join(format!("zdeck-theme-mixed-{}-{}",
            std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let _ = std::fs::remove_dir_all(&path);
        let store = ThemeStore::new(path.clone());
        let prepared = Arc::new(prepared_fixture());
        let raw = include_bytes!("../tests/fixtures/theme-assets/minimal.zip");
        store.install_prepared(Arc::new(raw.to_vec()), prepared.clone()).await.unwrap();
        let mut legacy_bytes: serde_json::Value = serde_json::from_slice(
            include_bytes!("../../tests/fixtures/theme-packages/midnight-maze.json"),
        ).unwrap();
        legacy_bytes["id"] = json!("maze-legacy");
        let legacy = store.install(&serde_json::to_vec(&legacy_bytes).unwrap()).await.unwrap();
        let absent = CustomThemeReference {
            id: "maze-trash".into(), version: "1.0.0".into(), digest: "a".repeat(64),
        };
        let mut deck = default_deck();
        deck.custom_theme = Some(prepared.descriptor.reference.clone());
        deck.pages[0].sections[0].theme = Some(Theme::Dark);
        deck.pages[0].sections[0].custom_theme = Some(prepared.descriptor.reference.clone());
        let mut legacy_section = deck.pages[0].sections[0].clone();
        legacy_section.id = "legacy-theme-section".into();
        legacy_section.controls.clear();
        legacy_section.custom_theme = Some(legacy.reference.clone());
        deck.pages[0].sections.push(legacy_section);
        deck.validate().unwrap();
        let mut trashed = deck.pages[0].sections[0].clone();
        trashed.id = "trash-theme".into();
        trashed.custom_theme = Some(absent);
        let trash = vec![crate::deck::TrashEntry::Section {
            id: trashed.id.clone(),
            deleted_at: 1,
            section: trashed,
            location: crate::deck::TrashLocation {
                page_id: deck.pages[0].id.clone(),
                page_name: deck.pages[0].name.clone(),
                section_id: None, section_name: None, index: 0,
            },
        }];
        // Trash is not part of the phone payload; only the deck itself decides appearance.
        assert_eq!(trash.len(), 1);
        let snapshot = appearance_snapshot(Some(&store), &deck).await;
        assert!(snapshot.theme_error.is_none(), "trash-only refs never report");
        assert_eq!(snapshot.external_themes.len(), 1);
        assert_eq!(snapshot.external_themes[0].reference, legacy.reference);
        assert_eq!(snapshot.prepared_themes.len(), 1);
        assert_eq!(snapshot.prepared_themes[0].reference, prepared.descriptor.reference);
        assert_eq!(snapshot.prepared_themes[0].descriptor_hint.descriptor_digest, prepared.descriptor_digest);
        let serialized = serde_json::to_string(&snapshot.prepared_themes).unwrap();
        assert!(!serialized.contains(&prepared.descriptor.css));
        assert!(!serialized.contains("zdeck-archive:"));
        std::fs::remove_dir_all(path).unwrap();
    }

    #[tokio::test]
    async fn corrupt_row_reports_an_error_while_ready_rows_remain() {
        use crate::deck::default_deck;
        use crate::theme_store::ThemeStore;
        let path = std::env::temp_dir().join(format!("zdeck-theme-corrupt-row-{}-{}",
            std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let _ = std::fs::remove_dir_all(&path);
        let store = ThemeStore::new(path.clone());
        let mut first_bytes: serde_json::Value = serde_json::from_slice(
            include_bytes!("../../tests/fixtures/theme-packages/midnight-maze.json"),
        ).unwrap();
        first_bytes["id"] = json!("maze-corrupt");
        let first = store.install(&serde_json::to_vec(&first_bytes).unwrap()).await.unwrap();
        let ready = store
            .install(crate::theme_store::test_support::valid_source().as_bytes())
            .await
            .unwrap();
        let raw = path.join("theme-assets").join("raw").join(format!("{}.json", first.reference.digest));
        let mut corrupt = std::fs::read(&raw).unwrap();
        corrupt[0] ^= 0xff;
        std::fs::write(&raw, corrupt).unwrap();
        let mut deck = default_deck();
        deck.custom_theme = Some(first.reference);
        deck.pages[0].sections[0].custom_theme = Some(ready.reference.clone());
        let snapshot = appearance_snapshot(Some(&store), &deck).await;
        assert_eq!(snapshot.external_themes.len(), 1);
        assert_eq!(snapshot.external_themes[0].reference, ready.reference);
        assert!(snapshot.prepared_themes.is_empty());
        assert_eq!(snapshot.theme_error, Some(THEME_UNAVAILABLE));
        std::fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn combined_snapshot_overflow_drops_only_optional_appearance_data() {
        let fixture = include_str!("../../tests/fixtures/theme-packages/midnight-maze.json");
        let reference = CustomThemeReference { id: "midnight-maze".into(), version: "0.1.0".into(), digest: "a".repeat(64) };
        let mut payload = json!({"deck": {"customTheme": reference}, "plugins": "x".repeat(4096 - 400)});
        let deck = payload["deck"].clone();
        let plugins = payload["plugins"].clone();
        let appearance = AppearanceSnapshot { external_themes: vec![ExternalThemeDefinition {
            reference, source: fixture.into(),
        }], prepared_themes: Vec::new(), theme_error: None };
        appearance.merge_into(&mut payload, 4096);
        assert_eq!(payload["externalThemes"], json!([]));
        assert_eq!(payload["preparedThemes"], json!([]));
        assert_eq!(payload["themeError"], THEME_TOO_LARGE);
        assert_eq!(payload["deck"], deck);
        assert_eq!(payload["plugins"], plugins);
        assert!(serde_json::to_vec(&payload).unwrap().len() <= 4096);
    }

    #[tokio::test]
    async fn oversized_appearance_payload_is_visible_and_does_not_mutate_the_deck() {
        let path = std::env::temp_dir().join(format!("zdeck-theme-payload-{}-{}",
            std::process::id(), std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let _ = std::fs::remove_dir_all(&path);
        let store = ThemeStore::new(path.clone());
        let fixture: serde_json::Value = serde_json::from_slice(include_bytes!("../../tests/fixtures/theme-packages/midnight-maze.json")).unwrap();
        let mut deck = default_deck();
        let mut section = deck.pages[0].sections[0].clone();
        section.controls.clear();
        deck.pages[0].sections.clear();
        for index in 0..9 {
            let mut package = fixture.clone();
            package["id"] = format!("maze-{index}").into();
            let mut bytes = serde_json::to_vec(&package).unwrap();
            bytes.resize(zdeck_schema::theme_package::MAX_THEME_PACKAGE_BYTES, b' ');
            let installed = store.install(&bytes).await.unwrap();
            let mut themed = section.clone();
            themed.id = format!("themed-{index}");
            themed.theme = Some(Theme::Dark);
            themed.custom_theme = Some(installed.reference);
            deck.pages[0].sections.push(themed);
        }
        deck.validate().unwrap();
        let original = deck.clone();
        let snapshot = appearance_snapshot(Some(&store), &deck).await;
        assert!(snapshot.external_themes.is_empty());
        assert_eq!(snapshot.theme_error, Some(THEME_TOO_LARGE));
        assert_eq!(deck, original);
        std::fs::remove_dir_all(path).unwrap();
    }
}

const MAX_THEME_RESOURCE_BYTES: usize = 32 * 1024 * 1024;

struct ThemeAssetRow {
    digest: String,
    bytes: usize,
    mime: &'static str,
}

fn theme_resource_not_found() -> ApiError {
    ApiError::not_found("That theme resource is not available.")
}

fn theme_resource_error(error: ThemeStoreError) -> ApiError {
    match error {
        ThemeStoreError::Unavailable { .. }
        | ThemeStoreError::Io { .. }
        | ThemeStoreError::LimitReached { .. } => {
            ApiError::unavailable("The theme resource is unavailable.")
        }
        _ => theme_resource_not_found(),
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_lower_hex64(value: &str) -> bool {
    value.len() == 64
        && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn is_theme_asset_key(value: &str) -> bool {
    let Some(number) = value.strip_prefix('a') else { return false };
    if number.is_empty() || number.len() > 2 || (number.len() > 1 && number.starts_with('0')) {
        return false;
    }
    number.bytes().all(|byte| byte.is_ascii_digit())
        && number.parse::<u8>().is_ok_and(|index| index < 16)
}

/// Strict route-token parser. Tokens are ASCII, so any percent spelling is non-canonical.
fn theme_resource_path(uri: &Uri, asset: bool) -> Result<(CustomThemeReference, String, Option<String>), ApiError> {
    if uri.query().is_some() {
        return Err(theme_resource_not_found());
    }
    let segments: Vec<&str> = uri.path().split('/').collect();
    let expected = if asset { 11 } else { 10 };
    let prefix = ["", "api", "v1", "theme-resources"];
    if segments.len() != expected
        || prefix.iter().zip(&segments).any(|(expected, actual)| expected != actual)
        || segments[1..].iter().any(|segment| segment.is_empty() || segment.contains('%'))
        || segments[9] != if asset { "assets" } else { "descriptor" }
    {
        return Err(theme_resource_not_found());
    }
    let reference = CustomThemeReference {
        id: segments[4].to_string(),
        version: segments[5].to_string(),
        digest: segments[6].to_string(),
    };
    if !reference.valid()
        || segments[7] != crate::theme_asset_prepare::VALIDATOR_VERSION
        || !is_lower_hex64(segments[8])
    {
        return Err(theme_resource_not_found());
    }
    let key = if asset {
        if !is_theme_asset_key(segments[10]) {
            return Err(theme_resource_not_found());
        }
        Some(segments[10].to_string())
    } else {
        None
    };
    Ok((reference, segments[8].to_string(), key))
}

/// One resource request is authorized only through an approved device and the current saved deck.
async fn authorize_theme_resource(inner: &Inner, headers: &HeaderMap) -> Result<AuthDevice, ApiError> {
    let auth = inner.authenticate(headers).await?;
    if headers.contains_key(header::ORIGIN) {
        inner.check_origin(headers)?;
    }
    let mut sites = headers
        .get_all(header::HeaderName::from_static("sec-fetch-site"))
        .iter();
    if let Some(value) = sites.next() {
        if sites.next().is_some() {
            return Err(ApiError::bad_request("The Sec-Fetch-Site header is invalid."));
        }
        let site = value
            .to_str()
            .map_err(|_| ApiError::bad_request("The Sec-Fetch-Site header is invalid."))?;
        if site != "same-origin" && site != "none" {
            return Err(ApiError::forbidden("Only same-origin theme resources are allowed."));
        }
    }
    if headers.contains_key(header::RANGE) {
        return Err(ApiError::new(
            StatusCode::RANGE_NOT_SATISFIABLE,
            "Theme resources do not support ranges.",
        ));
    }
    Ok(auth)
}

async fn require_theme_reference(inner: &Inner, reference: &CustomThemeReference) -> Result<(), ApiError> {
    let snapshot = load_saved_deck(inner).await?;
    if referenced_themes(&snapshot.deck).iter().any(|used| *used == reference) {
        Ok(())
    } else {
        Err(theme_resource_not_found())
    }
}

/// Recheck device identity and deck ownership after resource I/O, before handing off bytes.
async fn recheck_theme_resource(
    inner: &Inner,
    headers: &HeaderMap,
    auth: &AuthDevice,
    reference: &CustomThemeReference,
) -> Result<(), ApiError> {
    let again = inner.authenticate(headers).await?;
    if again.hash != auth.hash {
        return Err(ApiError::unauthorized("This device credential is no longer valid."));
    }
    require_theme_reference(inner, reference).await
}

fn descriptor_asset_row(descriptor: &[u8], key: &str) -> Result<ThemeAssetRow, ApiError> {
    let value: serde_json::Value =
        serde_json::from_slice(descriptor).map_err(|_| theme_resource_not_found())?;
    let rows = value
        .get("assets")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(theme_resource_not_found)?;
    let mut found = None;
    for row in rows {
        if row.get("key").and_then(serde_json::Value::as_str) != Some(key) {
            continue;
        }
        if found.is_some() {
            return Err(theme_resource_not_found());
        }
        let digest = row
            .get("digest")
            .and_then(serde_json::Value::as_str)
            .filter(|digest| is_lower_hex64(digest))
            .ok_or_else(theme_resource_not_found)?;
        let bytes = row
            .get("bytes")
            .and_then(serde_json::Value::as_u64)
            .and_then(|bytes| usize::try_from(bytes).ok())
            .filter(|bytes| *bytes > 0 && *bytes <= MAX_THEME_RESOURCE_BYTES)
            .ok_or_else(theme_resource_not_found)?;
        let mime = match row.get("mime").and_then(serde_json::Value::as_str) {
            Some("image/png") => "image/png",
            Some("font/ttf") => "font/ttf",
            Some("font/otf") => "font/otf",
            _ => return Err(theme_resource_not_found()),
        };
        found = Some(ThemeAssetRow { digest: digest.to_string(), bytes, mime });
    }
    found.ok_or_else(theme_resource_not_found)
}

fn theme_resource_response(content_type: &'static str, bytes: Vec<u8>) -> Response {
    let length = bytes.len();
    let mut response = Response::new(Body::from(bytes));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(content_type),
    );
    response.headers_mut().insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&length.to_string()).unwrap_or(HeaderValue::from_static("0")),
    );
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    response
}

async fn theme_resource_method_not_allowed() -> Response {
    ApiError::new(
        StatusCode::METHOD_NOT_ALLOWED,
        "Only GET is supported for theme resources.",
    )
    .into_response()
}

async fn theme_resource_descriptor(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    uri: Uri,
) -> Result<Response, ApiError> {
    let auth = authorize_theme_resource(inner.as_ref(), &headers).await?;
    let (reference, descriptor_digest, _) = theme_resource_path(&uri, false)?;
    require_theme_reference(inner.as_ref(), &reference).await?;
    let store = inner.themes.as_deref().ok_or_else(theme_resource_not_found)?;
    // shortcut: this bounds request preparation and the disk read, not the later HTTP body
    // transfer; upgrade to a transfer-scoped lease if whole-delivery concurrency must be capped.
    let _permit = inner
        .resource_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::too_many_requests("Too many theme resource reads. Try again shortly."))?;
    let bytes = store
        .resource_descriptor(&reference, crate::theme_asset_prepare::VALIDATOR_VERSION, &descriptor_digest)
        .await
        .map_err(theme_resource_error)?;
    if sha256_hex(&bytes) != descriptor_digest {
        return Err(theme_resource_not_found());
    }
    recheck_theme_resource(inner.as_ref(), &headers, &auth, &reference).await?;
    Ok(theme_resource_response("application/json; charset=utf-8", bytes))
}

async fn theme_resource_asset(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    uri: Uri,
) -> Result<Response, ApiError> {
    let auth = authorize_theme_resource(inner.as_ref(), &headers).await?;
    let (reference, descriptor_digest, key) = theme_resource_path(&uri, true)?;
    let key = key.ok_or_else(theme_resource_not_found)?;
    require_theme_reference(inner.as_ref(), &reference).await?;
    let store = inner.themes.as_deref().ok_or_else(theme_resource_not_found)?;
    let _permit = inner
        .resource_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::too_many_requests("Too many theme resource reads. Try again shortly."))?;
    let descriptor = store
        .resource_descriptor(&reference, crate::theme_asset_prepare::VALIDATOR_VERSION, &descriptor_digest)
        .await
        .map_err(theme_resource_error)?;
    if sha256_hex(&descriptor) != descriptor_digest {
        return Err(theme_resource_not_found());
    }
    let row = descriptor_asset_row(&descriptor, &key)?;
    let bytes = store
        .resource_asset(
            &reference,
            crate::theme_asset_prepare::VALIDATOR_VERSION,
            &descriptor_digest,
            &key,
        )
        .await
        .map_err(theme_resource_error)?;
    if bytes.len() != row.bytes || sha256_hex(&bytes) != row.digest {
        return Err(theme_resource_not_found());
    }
    recheck_theme_resource(inner.as_ref(), &headers, &auth, &reference).await?;
    Ok(theme_resource_response(row.mime, bytes))
}


#[cfg(test)]
mod theme_resource_route_tests {
    use super::*;
    use crate::deck::{default_deck, DECK_FILE_NAME, DeckStore, Theme, TrashEntry, TrashLocation};
    use crate::system::{CommandRunner, CommandSpec, RunOutput, SystemError, SystemState};
    use crate::theme_asset_prepare::{PreparedThemeArchive, VALIDATOR_VERSION};
    use crate::theme_store::{prepared_fixture, ThemeStore};
    use std::future::Future;
    use std::path::PathBuf;
    use std::pin::Pin;
    use std::sync::atomic::{AtomicU64, AtomicUsize};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    const HOST: &str = "deck.tailnet.ts.net";
    const TEST_ORIGIN: &str = "https://deck.tailnet.ts.net";
    const RAW: &[u8] = include_bytes!("../tests/fixtures/theme-assets/minimal.zip");
    static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "deck-theme-resource-{}-{}",
                std::process::id(),
                NEXT_TEMP.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = std::fs::remove_dir_all(&path);
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    struct CountingRunner(AtomicUsize);
    impl CommandRunner for CountingRunner {
        fn run<'a>(
            &'a self,
            _spec: &'a CommandSpec,
        ) -> Pin<Box<dyn Future<Output = Result<RunOutput, SystemError>> + Send + 'a>> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Box::pin(async move {
                Err(SystemError::Timeout { message: "unexpected command".into() })
            })
        }
    }

    struct NoAssets;
    impl AssetProvider for NoAssets {
        fn get(&self, _path: &str) -> Option<PublicAsset> {
            None
        }
    }

    struct ResourceEnv {
        service: RunningService,
        port: u16,
        deck: Arc<DeckStore>,
        prepared: Arc<PreparedThemeArchive>,
        runner: Arc<CountingRunner>,
        dir: TempDir,
    }

    async fn resource_env() -> ResourceEnv {
        let dir = TempDir::new();
        let prepared = Arc::new(prepared_fixture());
        let themes = Arc::new(ThemeStore::new(dir.0.clone()));
        themes
            .install_prepared(Arc::new(RAW.to_vec()), prepared.clone())
            .await
            .unwrap();
        let mut deck = default_deck();
        deck.custom_theme = Some(prepared.descriptor.reference.clone());
        deck.validate().unwrap();
        let deck_store = Arc::new(DeckStore::new(dir.0.join(DECK_FILE_NAME)));
        deck_store.save(0, deck, vec![]).await.unwrap();
        let runner = Arc::new(CountingRunner(AtomicUsize::new(0)));
        let system = Arc::new(SystemState::with_runner_and_timeouts(
            runner.clone(),
            crate::system::Timeouts::default(),
        ));
        let config = ServiceConfig {
            origin: TEST_ORIGIN.into(),
            mode: ConnectionMode::default(),
            port: 0,
            deck: deck_store.clone(),
            actions: Arc::new(ActionDispatcher::new(
                Arc::new(ObsState::new()),
                system,
                Arc::new(PluginRegistry::default()),
            )),
            assets: Arc::new(NoAssets),
            clock: Arc::new(SystemClock),
            limits: Limits::default(),
            themes: Some(themes),
            theme_settings: Arc::default(),
        };
        let service = start(config).await.unwrap();
        ResourceEnv {
            port: service.port(),
            service,
            deck: deck_store,
            prepared,
            runner,
            dir,
        }
    }

    async fn http(
        port: u16,
        method: &str,
        path: &str,
        cookie: Option<&str>,
        body: Option<&str>,
        extra: &[(&str, &str)],
    ) -> (u16, Vec<(String, String)>, Vec<u8>) {
        let mut request = format!(
            "{method} {path} HTTP/1.1\r\nHost: {HOST}\r\nOrigin: {TEST_ORIGIN}\r\nConnection: close\r\n"
        );
        if let Some(cookie) = cookie {
            request.push_str(&format!("Cookie: {COOKIE_NAME}={cookie}\r\n"));
        }
        for (name, value) in extra {
            request.push_str(&format!("{name}: {value}\r\n"));
        }
        if let Some(body) = body {
            request.push_str("Content-Type: application/json\r\n");
            request.push_str(&format!("Content-Length: {}\r\n", body.len()));
        }
        request.push_str("\r\n");
        if let Some(body) = body {
            request.push_str(body);
        }
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        stream.write_all(request.as_bytes()).await.unwrap();
        let mut response = Vec::new();
        tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut response))
            .await
            .expect("response timeout")
            .unwrap();
        let split = response.windows(4).position(|window| window == b"\r\n\r\n").unwrap();
        let head = std::str::from_utf8(&response[..split]).unwrap();
        let mut lines = head.split("\r\n");
        let status = lines.next().unwrap().split_whitespace().nth(1).unwrap().parse().unwrap();
        let headers: Vec<(String, String)> = lines
            .filter_map(|line| line.split_once(": ").map(|(n, v)| (n.to_ascii_lowercase(), v.to_string())))
            .collect();
        let mut body = response[split + 4..].to_vec();
        if headers.iter().any(|(name, value)| name == "transfer-encoding" && value.contains("chunked")) {
            let mut decoded = Vec::new();
            let mut data = body.as_slice();
            loop {
                let Some(end) = data.windows(2).position(|window| window == b"\r\n") else { break };
                let size = usize::from_str_radix(std::str::from_utf8(&data[..end]).unwrap().split(';').next().unwrap(), 16).unwrap();
                data = &data[end + 2..];
                if size == 0 { break; }
                decoded.extend_from_slice(&data[..size]);
                data = &data[size + 2..];
            }
            body = decoded;
        }
        (status, headers, body)
    }

    fn header<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
        headers.iter().find(|(key, _)| key == name).map(|(_, value)| value.as_str())
    }

    async fn pair(env: &ResourceEnv, name: &str) -> (String, String) {
        let invitation = env.service.create_invitation().await.unwrap();
        let body = json!({"invitation": invitation.invitation, "name": name}).to_string();
        let (status, headers, body) = http(env.port, "POST", "/api/v1/pair", None, Some(&body), &[]).await;
        assert_eq!(status, 200, "pair failed: {}", String::from_utf8_lossy(&body));
        let request_id = serde_json::from_slice::<serde_json::Value>(&body).unwrap()["requestId"]
            .as_str().unwrap().to_string();
        let set_cookie = header(&headers, "set-cookie").unwrap();
        let token = set_cookie.split(';').next().unwrap().split_once('=').unwrap().1.to_string();
        (request_id, token)
    }

    async fn approved(env: &ResourceEnv, name: &str) -> (String, String) {
        let (request_id, token) = pair(env, name).await;
        env.service.approve_device(&request_id).await.unwrap();
        (request_id, token)
    }

    fn prefix(prepared: &PreparedThemeArchive) -> String {
        let reference = &prepared.descriptor.reference;
        format!(
            "/api/v1/theme-resources/{}/{}/{}/{}/{}",
            reference.id, reference.version, reference.digest, VALIDATOR_VERSION, prepared.descriptor_digest
        )
    }

    fn descriptor_path(prepared: &PreparedThemeArchive) -> String {
        format!("{}/descriptor", prefix(prepared))
    }

    fn asset_path(prepared: &PreparedThemeArchive, key: &str) -> String {
        format!("{}/assets/{key}", prefix(prepared))
    }

    #[tokio::test]
    async fn resource_routes_require_an_approved_device_and_serve_verified_bytes() {
        let env = resource_env().await;
        let prepared = env.prepared.clone();
        let path = descriptor_path(&prepared);

        let (status, _, _) = http(env.port, "GET", &path, None, None, &[]).await;
        assert_eq!(status, 401, "anonymous resource read");
        let (request_id, pending) = pair(&env, "Pending").await;
        let (status, _, _) = http(env.port, "GET", &path, Some(&pending), None, &[]).await;
        assert_eq!(status, 403, "pending device resource read");
        env.service.approve_device(&request_id).await.unwrap();
        let cookie = pending;

        // The authenticated state advertises only the prepared hint; no archive, CSS or asset bytes.
        let (status, _, body) = http(env.port, "GET", "/api/v1/state", Some(&cookie), None, &[]).await;
        assert_eq!(status, 200);
        let state: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(state["externalThemes"], json!([]));
        assert_eq!(state["preparedThemes"].as_array().unwrap().len(), 1);
        assert_eq!(state["preparedThemes"][0]["reference"], json!(prepared.descriptor.reference));
        assert_eq!(state["preparedThemes"][0]["descriptorHint"]["validatorVersion"], json!(VALIDATOR_VERSION));
        assert_eq!(state["preparedThemes"][0]["descriptorHint"]["descriptorDigest"], json!(prepared.descriptor_digest));
        assert!(!body.windows(4).any(|window| window == b"PK\x03\x04"), "no original ZIP");
        let text = String::from_utf8_lossy(&body);
        assert!(!text.contains(&prepared.descriptor.css), "no descriptor CSS");
        assert!(!text.contains("zdeck-archive:"), "no base64 archive source");

        for extra in [vec![("Origin", "https://evil.example")], vec![("Sec-Fetch-Site", "cross-site")]] {
            let (status, _, _) = http(env.port, "GET", &path, Some(&cookie), None, &extra).await;
            assert_eq!(status, 403, "cross-site resource read");
        }

        let (status, headers, body) = http(env.port, "GET", &path, Some(&cookie), None, &[]).await;
        assert_eq!(status, 200, "descriptor: {}", String::from_utf8_lossy(&body));
        assert_eq!(header(&headers, "content-type"), Some("application/json; charset=utf-8"));
        assert_eq!(header(&headers, "cache-control"), Some("no-store"));
        assert_eq!(header(&headers, "x-content-type-options"), Some("nosniff"));
        assert_eq!(header(&headers, "referrer-policy"), Some("no-referrer"));
        assert_eq!(header(&headers, "cross-origin-resource-policy"), Some("same-origin"));
        assert_eq!(header(&headers, "vary"), Some("Cookie"));
        assert_eq!(header(&headers, "content-length"), Some(body.len().to_string().as_str()));
        assert_eq!(body, prepared.descriptor_bytes);
        assert_eq!(sha256_hex(&body), prepared.descriptor_digest);

        let row = &prepared.descriptor.assets[0];
        let asset = asset_path(&prepared, &row.key);
        let (status, headers, body) = http(env.port, "GET", &asset, Some(&cookie), None, &[]).await;
        assert_eq!(status, 200);
        assert_eq!(header(&headers, "content-type"), Some(row.mime));
        assert_eq!(header(&headers, "cache-control"), Some("no-store"));
        assert_eq!(header(&headers, "content-length"), Some(body.len().to_string().as_str()));
        assert_eq!(body, prepared.assets[0].bytes);
        assert_eq!(sha256_hex(&body), row.digest);
        assert_ne!(body, RAW);
        assert!(!body.windows(4).any(|window| window == b"PK\x03\x04"));

        let (status, _, _) = http(env.port, "HEAD", &path, Some(&cookie), None, &[]).await;
        assert_eq!(status, 405, "HEAD must be rejected explicitly");
        let (status, _, _) = http(env.port, "GET", &path, Some(&cookie), None, &[("Range", "bytes=0-1")]).await;
        assert_eq!(status, 416, "ranges are not supported");
        assert_eq!(env.runner.0.load(Ordering::SeqCst), 0, "no action may be dispatched");
    }

    #[tokio::test]
    async fn resource_routes_hide_unreferenced_missing_stale_and_traversal_tokens() {
        let env = resource_env().await;
        let prepared = env.prepared.clone();
        let reference = prepared.descriptor.reference.clone();
        let (_, cookie) = approved(&env, "Reader").await;
        let wrong_digest = "0".repeat(64);

        let wrong_reference = format!(
            "/api/v1/theme-resources/{}/{}/{}/{}/{}/descriptor",
            reference.id, reference.version, wrong_digest, VALIDATOR_VERSION, prepared.descriptor_digest
        );
        let (status, _, _) = http(env.port, "GET", &wrong_reference, Some(&cookie), None, &[]).await;
        assert_eq!(status, 404);
        let stale_validator = descriptor_path(&prepared).replace(VALIDATOR_VERSION, "theme-assets-0");
        let (status, _, _) = http(env.port, "GET", &stale_validator, Some(&cookie), None, &[]).await;
        assert_eq!(status, 404);
        let wrong_descriptor = descriptor_path(&prepared).replace(&prepared.descriptor_digest, &wrong_digest);
        let (status, _, _) = http(env.port, "GET", &wrong_descriptor, Some(&cookie), None, &[]).await;
        assert_eq!(status, 404);
        for path in [
            asset_path(&prepared, "a99"),
            asset_path(&prepared, "a0%2F..%2F..%2Fraw"),
            format!("{}/assets/../../raw", prefix(&prepared)),
            format!("{}?token=x", descriptor_path(&prepared)),
        ] {
            let (status, _, _) = http(env.port, "GET", &path, Some(&cookie), None, &[]).await;
            assert_eq!(status, 404, "invalid asset token {path}");
        }

        let mut section_deck = default_deck();
        section_deck.pages[0].sections[0].theme = Some(Theme::Dark);
        section_deck.pages[0].sections[0].custom_theme = Some(reference.clone());
        section_deck.validate().unwrap();
        let revision = env.deck.save(1, section_deck, vec![]).await.unwrap().revision;
        let (status, _, body) = http(env.port, "GET", &descriptor_path(&prepared), Some(&cookie), None, &[]).await;
        assert_eq!(status, 200, "section custom theme is referenced: {}", String::from_utf8_lossy(&body));

        let deck = default_deck();
        let mut trashed = deck.pages[0].sections[0].clone();
        trashed.id = "trashed-theme-section".into();
        trashed.theme = Some(Theme::Dark);
        trashed.custom_theme = Some(reference.clone());
        let trash = vec![TrashEntry::Section {
            id: "trashed-theme-section".into(),
            deleted_at: 1,
            section: trashed,
            location: TrashLocation {
                page_id: deck.pages[0].id.clone(),
                page_name: deck.pages[0].name.clone(),
                section_id: None,
                section_name: None,
                index: 0,
            },
        }];
        let revision = env.deck.save(revision, deck, trash).await.unwrap().revision;
        let (status, _, _) = http(env.port, "GET", &descriptor_path(&prepared), Some(&cookie), None, &[]).await;
        assert_eq!(status, 404, "Trash-only references never grant access");

        let mut deck = default_deck();
        deck.custom_theme = Some(reference.clone());
        deck.validate().unwrap();
        env.deck.save(revision, deck, vec![]).await.unwrap();

        let row = &prepared.descriptor.assets[0];
        let path = env
            .dir
            .0
            .join("theme-assets/prepared")
            .join(&reference.digest)
            .join(format!("{VALIDATOR_VERSION}.{}", prepared.descriptor_digest))
            .join(&row.digest);
        assert!(path.is_file());
        std::fs::remove_file(path).unwrap();
        let (status, _, body) = http(env.port, "GET", &asset_path(&prepared, &row.key), Some(&cookie), None, &[]).await;
        assert_eq!(status, 404, "missing prepared asset must not fall back to original bytes");
        assert_ne!(body, RAW);
        assert_eq!(env.runner.0.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn resource_routes_deny_after_revoke_and_stop() {
        let env = resource_env().await;
        let prepared = env.prepared.clone();
        let path = descriptor_path(&prepared);
        let (request_id, cookie) = approved(&env, "Revoked").await;
        let (status, _, _) = http(env.port, "GET", &path, Some(&cookie), None, &[]).await;
        assert_eq!(status, 200);
        env.service.revoke_device(&request_id).await.unwrap();
        let (status, _, _) = http(env.port, "GET", &path, Some(&cookie), None, &[]).await;
        assert!(matches!(status, 401 | 403), "revoked device status {status}");

        let (_, cookie) = approved(&env, "Stopped").await;
        let (status, _, _) = http(env.port, "GET", &path, Some(&cookie), None, &[]).await;
        assert_eq!(status, 200);
        env.service.stop().await;
        assert!(
            TcpStream::connect(("127.0.0.1", env.port)).await.is_err(),
            "stopped service must refuse connections"
        );
    }
}

async fn state(State(inner): State<Arc<Inner>>, headers: HeaderMap) -> Result<Response, ApiError> {
    inner.authenticate(&headers).await?;
    let snapshot = load_saved_deck(inner.as_ref()).await?;
    let appearance = appearance_snapshot(inner.themes.as_deref(), &snapshot.deck).await;
    let mut payload = json!({
        "protocolVersion": PROTOCOL_VERSION,
        "revision": snapshot.revision,
        "deck": snapshot.deck,
        "plugins": inner.actions.presentation_plugins().await,
        "themeSettings": inner.theme_settings.preferences(),
    });
    appearance.merge_into(&mut payload, inner.limits.max_socket_payload);
    Ok(json_response(StatusCode::OK, &payload))
}

async fn refresh_reading(State(inner): State<Arc<Inner>>, headers: HeaderMap, Path(id): Path<String>) -> Result<Response, ApiError> {
    // Same-origin GET fetches normally omit Origin. Strict cookies + host guard protect this read.
    if headers.contains_key(header::ORIGIN) { inner.check_origin(&headers)?; }
    if single_header(&headers, header::HeaderName::from_static("sec-fetch-site")).is_some_and(|site| site != "same-origin" && site != "none") {
        return Err(ApiError::forbidden("Only same-origin readings are allowed."));
    }
    let auth = inner.authenticate(&headers).await?;
    let now = inner.clock.now();
    {
        let mut registry = inner.registry.lock().await;
        let device = registry.devices.get_mut(&auth.hash).ok_or_else(|| ApiError::unauthorized("Device unavailable."))?;
        device.command_times.retain(|attempt| now.duration_since(*attempt) <= inner.limits.command_window);
        if device.command_times.len() >= inner.limits.command_rate { return Err(ApiError::too_many_requests("Too many requests. Wait a moment.")); }
        device.command_times.push_back(now);
    }
    let snapshot = load_saved_deck(inner.as_ref()).await?;
    let control = find_control(&snapshot.deck, &id).ok_or_else(|| ApiError::bad_request("Saved value not found."))?;
    let result = inner.actions.refresh_value(control).await;
    // Return the safe stopped/unknown snapshot on read failure, never an old successful value.
    let plugins = inner.actions.presentation_plugins().await;
    let appearance = appearance_snapshot(inner.themes.as_deref(), &snapshot.deck).await;
    let mut payload = json!({ "protocolVersion": PROTOCOL_VERSION,
        "revision": snapshot.revision, "deck": snapshot.deck, "plugins": plugins,
        "readingFailed": result.is_err(), "themeSettings": inner.theme_settings.preferences() });
    appearance.merge_into(&mut payload, inner.limits.max_socket_payload);
    Ok(json_response(StatusCode::OK, &payload))
}

async fn events(
    State(inner): State<Arc<Inner>>,
    mut request: Request,
) -> Result<Response, ApiError> {
    inner.check_origin(request.headers())?;
    let auth = inner.authenticate(request.headers()).await?;
    let key = validate_upgrade(request.headers())?;
    let permit = inner
        .socket_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::too_many_requests("Too many live connections."))?;
    let accept = websocket_accept(&key);
    let on_upgrade = hyper::upgrade::on(&mut request);
    let device_id = auth.record.request_id.clone();
    let task_inner = Arc::clone(&inner);
    tokio::spawn(async move {
        inner.connected_sockets.fetch_add(1, Ordering::Relaxed);
        let lease = SocketLease {
            inner: Arc::clone(&task_inner),
            _permit: permit,
        };
        let _ = run_socket(task_inner, auth.hash, device_id, on_upgrade).await;
        drop(lease);
    });

    let mut response = Response::new(Body::empty());
    *response.status_mut() = StatusCode::SWITCHING_PROTOCOLS;
    response
        .headers_mut()
        .insert(header::CONNECTION, HeaderValue::from_static("Upgrade"));
    response
        .headers_mut()
        .insert(header::UPGRADE, HeaderValue::from_static("websocket"));
    response.headers_mut().insert(
        header::SEC_WEBSOCKET_ACCEPT,
        HeaderValue::from_str(&accept).map_err(|_| ApiError::internal())?,
    );
    Ok(response)
}

struct SocketLease {
    inner: Arc<Inner>,
    _permit: OwnedSemaphorePermit,
}

impl Drop for SocketLease {
    fn drop(&mut self) {
        self.inner.connected_sockets.fetch_sub(1, Ordering::Relaxed);
    }
}

async fn run_socket(
    inner: Arc<Inner>,
    hash: [u8; 32],
    device_id: String,
    on_upgrade: hyper::upgrade::OnUpgrade,
) -> Result<(), ()> {
    let upgraded = hyper_util::rt::TokioIo::new(on_upgrade.await.map_err(|_| ())?);
    let socket = ServerBuilder::new()
        .limits(WsLimits::default().max_payload_len(Some(inner.limits.max_socket_payload)))
        .serve(upgraded);
    let (mut sink, mut stream) = socket.split();
    let mut shutdown = inner.shutdown.subscribe();
    let mut revoke = inner.revoke.subscribe();
    let mut saved = inner.deck.subscribe();
    let mut themes = inner.themes.as_ref().map(|store| store.subscribe());
    let mut theme_settings = inner.theme_settings.subscribe();
    // A stop may have happened before this socket subscribed to the broadcast.
    if inner.stopped.load(Ordering::SeqCst) {
        let _ = sink
            .send(Message::close(
                Some(CloseCode::GOING_AWAY),
                "Service stopped",
            ))
            .await;
        return Ok(());
    }

    let initial = match load_saved_deck(inner.as_ref()).await {
        Ok(snapshot) => snapshot,
        Err(_) => {
            let _ = sink
                .send(Message::close(
                    Some(CloseCode::INTERNAL_SERVER_ERROR),
                    "Deck unavailable",
                ))
                .await;
            return Ok(());
        }
    };
    if !inner.is_approved(&hash).await {
        let _ = sink
            .send(Message::close(
                Some(CloseCode::POLICY_VIOLATION),
                "Device is not approved",
            ))
            .await;
        return Ok(());
    }
    if send_snapshot(&mut sink, &initial, &inner).await.is_err() {
        return Ok(());
    }

    let mut expiry_check = tokio::time::interval(Duration::from_secs(30));
    loop {
        tokio::select! {
            _ = expiry_check.tick() => {
                if !inner.is_approved(&hash).await {
                    let _ = sink.send(Message::close(Some(CloseCode::POLICY_VIOLATION), "Device approval expired or invalidated")).await;
                    break;
                }
            }
            _ = shutdown.recv() => {
                let _ = sink.send(Message::close(Some(CloseCode::GOING_AWAY), "Service stopped")).await;
                break;
            }
            event = revoke.recv() => {
                match event {
                    Ok(request_id) if request_id == device_id => {
                        let _ = sink.send(Message::close(Some(CloseCode::POLICY_VIOLATION), "Device revoked")).await;
                        break;
                    }
                    Ok(_) => {}
                    Err(broadcast::error::RecvError::Lagged(_)) => {
                        let _ = sink.send(Message::close(Some(CloseCode::POLICY_VIOLATION), "Connection invalidated")).await;
                        break;
                    }
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            changed = saved.changed() => {
                if changed.is_err() {
                    break;
                }
                if !inner.is_approved(&hash).await {
                    let _ = sink.send(Message::close(Some(CloseCode::POLICY_VIOLATION), "Device revoked")).await;
                    break;
                }
                match load_saved_deck(inner.as_ref()).await {
                    Ok(snapshot) => {
                        if send_snapshot(&mut sink, &snapshot, &inner).await.is_err() {
                            break;
                        }
                    }
                    Err(_) => {
                        let _ = sink.send(Message::close(Some(CloseCode::INTERNAL_SERVER_ERROR), "Deck unavailable")).await;
                        break;
                    }
                }
            }
            _ = async {
                tokio::select! {
                    _ = theme_settings.changed() => {},
                    _ = async {
                        match themes.as_mut() {
                            Some(themes) => {
                                if themes.changed().await.is_err() {
                                    std::future::pending::<()>().await;
                                }
                            }
                            None => std::future::pending::<()>().await,
                        }
                    } => {},
                }
            } => {
                if !inner.is_approved(&hash).await {
                    let _ = sink.send(Message::close(Some(CloseCode::POLICY_VIOLATION), "Device revoked")).await;
                    break;
                }
                // A package or built-in tone may have changed without a deck edit.
                match load_saved_deck(inner.as_ref()).await {
                    Ok(snapshot) => {
                        if send_snapshot(&mut sink, &snapshot, &inner).await.is_err() {
                            break;
                        }
                    }
                    Err(_) => {
                        let _ = sink.send(Message::close(Some(CloseCode::INTERNAL_SERVER_ERROR), "Deck unavailable")).await;
                        break;
                    }
                }
            }
            message = stream.next() => {
                match message {
                    Some(Ok(message)) if message.is_close() => break,
                    Some(Ok(message)) if message.is_ping() => {
                        let payload = message.into_payload();
                        if sink.send(Message::pong(payload)).await.is_err() {
                            break;
                        }
                    }
                    Some(Ok(_)) => {}
                    Some(Err(_)) | None => break,
                }
            }
        }
    }
    let _ = sink
        .send(Message::close(Some(CloseCode::NORMAL_CLOSURE), ""))
        .await;
    Ok(())
}

async fn send_snapshot<S>(sink: &mut S, snapshot: &crate::deck::DeckSnapshot, inner: &Inner) -> Result<(), ()>
where
    S: Sink<Message, Error = tokio_websockets::Error> + Unpin,
{
    let appearance = appearance_snapshot(inner.themes.as_deref(), &snapshot.deck).await;
    let mut payload = json!({
        "type": "snapshot",
        "themeSettings": inner.theme_settings.preferences(),
        "protocolVersion": PROTOCOL_VERSION,
        "revision": snapshot.revision,
        "deck": snapshot.deck,
        "plugins": inner.actions.presentation_plugins().await,
    });
    appearance.merge_into(&mut payload, inner.limits.max_socket_payload);
    let text = serde_json::to_string(&payload).map_err(|_| ())?;
    if text.len() > inner.limits.max_socket_payload {
        let _ = sink
            .send(Message::close(Some(CloseCode::MESSAGE_TOO_BIG), "Snapshot too large"))
            .await;
        return Err(());
    }
    sink.send(Message::text(text)).await.map_err(|_| ())
}

async fn command(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    request: Request,
) -> Result<Response, ApiError> {
    inner.check_origin(&headers)?;
    let auth = inner.authenticate(&headers).await?;
    let request: CommandRequest = read_json(inner.as_ref(), request).await?;
    validate_command_request(&request)?;
    // Revision is intentionally excluded: a retry with a newer revision still
    // refers to the same reserved command and must not run the effect again.
    let fingerprint = serde_json::to_string(&CommandFingerprint {
        id: &request.id,
        control_id: &request.control_id,
        value: request.value,
    })
    .map_err(|_| ApiError::internal())?;
    let key = CommandKey {
        device_id: auth.record.request_id.clone(),
        command_id: request.id.clone(),
    };

    if let Some(existing) = existing_command(&inner, &key, &fingerprint).await? {
        return Ok(json_response(StatusCode::OK, &existing));
    }

    let permit = inner
        .command_slots
        .clone()
        .try_acquire_owned()
        .map_err(|_| ApiError::too_many_requests("Too many actions are in flight."))?;
    let snapshot = load_saved_deck(inner.as_ref()).await?;
    if snapshot.revision != request.revision {
        return Err(ApiError::conflict(
            "The saved deck changed. Load a fresh snapshot before sending actions.",
        ));
    }
    let control = find_control(&snapshot.deck, &request.control_id)
        .ok_or_else(|| ApiError::bad_request("The control is not in the saved deck."))?;
    validate_action_value(control, request.value).map_err(|error| ApiError::bad_request(error.message))?;

    {
        let now = inner.clock.now();
        let mut registry = inner.registry.lock().await;
        registry.prune(now, inner.clock.now_ms(), &inner.limits);
        if let Some(existing) = registry.commands.get(&key) {
            if existing.fingerprint != fingerprint {
                return Err(ApiError::conflict(
                    "This command ID was already used with different input.",
                ));
            }
            return Ok(json_response(StatusCode::OK, &existing.result));
        }
        if registry.commands.len() >= inner.limits.command_cache {
            return Err(ApiError::too_many_requests(
                "The action result cache is full. Try again later.",
            ));
        }
        let Some(device) = registry.devices.get_mut(&auth.hash) else {
            return Err(ApiError::unauthorized(
                "This device credential is no longer valid.",
            ));
        };
        if inner.stopped.load(Ordering::SeqCst) || device.status != DeviceStatus::Approved {
            return Err(ApiError::unauthorized(
                "This device credential is no longer valid.",
            ));
        }
        device
            .command_times
            .retain(|attempt| now.duration_since(*attempt) <= inner.limits.command_window);
        if device.command_times.len() >= inner.limits.command_rate {
            return Err(ApiError::too_many_requests(
                "Too many actions. Wait a moment and try again.",
            ));
        }
        device.command_times.push_back(now);
        registry.commands.insert(
            key.clone(),
            CommandRecord {
                fingerprint,
                result: CommandResult {
                    id: request.id.clone(),
                    state: CommandState::Pending,
                    code: None,
                    message: "Action accepted.".to_string(),
                    observed: None,
                },
                completed_at: None,
            },
        );
    }

    let mut guard = CommandGuard::new(Arc::clone(&inner), key.clone(), matches!(&control.action, ControlAction::Plugin { .. }));
    let result = inner.actions.execute_saved(&request.id, control, &snapshot.deck, request.value).await
        .map_err(|error| ApiError::bad_request(error.message))?;
    {
        let now = inner.clock.now();
        let mut registry = inner.registry.lock().await;
        registry.prune(now, inner.clock.now_ms(), &inner.limits);
        if let Some(record) = registry.commands.get_mut(&key) {
            record.result = result.clone();
            record.completed_at = Some(now);
        }
    }
    guard.complete();
    drop(permit);
    Ok(json_response(StatusCode::OK, &result))
}

/// Marks a reserved command as unknown if the request future is dropped before
/// the result is recorded. That covers a client disconnect after a possible
/// mutation without claiming the action failed.
struct CommandGuard {
    inner: Arc<Inner>,
    key: CommandKey,
    completed: bool,
    plugin: bool,
}

impl CommandGuard {
    fn new(inner: Arc<Inner>, key: CommandKey, plugin: bool) -> Self {
        Self {
            inner,
            key,
            completed: false,
            plugin,
        }
    }

    fn complete(&mut self) {
        self.completed = true;
    }
}

impl Drop for CommandGuard {
    fn drop(&mut self) {
        if self.completed {
            return;
        }
        let inner = Arc::clone(&self.inner);
        let key = self.key.clone();
        let plugin = self.plugin;
        tokio::spawn(async move {
            let now = inner.clock.now();
            let mut registry = inner.registry.lock().await;
            registry.prune(now, inner.clock.now_ms(), &inner.limits);
            if let Some(record) = registry.commands.get_mut(&key) {
                if record.completed_at.is_none() {
                    record.result = interrupted_result(&record.result.id, plugin);
                    record.completed_at = Some(now);
                }
            }
        });
    }
}

async fn existing_command(
    inner: &Inner,
    key: &CommandKey,
    fingerprint: &str,
) -> Result<Option<CommandResult>, ApiError> {
    let now = inner.clock.now();
    let mut registry = inner.registry.lock().await;
    registry.prune(now, inner.clock.now_ms(), &inner.limits);
    if let Some(existing) = registry.commands.get(key) {
        if existing.fingerprint != fingerprint {
            return Err(ApiError::conflict(
                "This command ID was already used with different input.",
            ));
        }
        return Ok(Some(existing.result.clone()));
    }
    Ok(None)
}

async fn command_result(
    State(inner): State<Arc<Inner>>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, ApiError> {
    let auth = inner.authenticate(&headers).await?;
    validate_id(&id, "command")?;
    let key = CommandKey {
        device_id: auth.record.request_id,
        command_id: id,
    };
    let now = inner.clock.now();
    let mut registry = inner.registry.lock().await;
    registry.prune(now, inner.clock.now_ms(), &inner.limits);
    let result = registry
        .commands
        .get(&key)
        .map(|record| record.result.clone())
        .ok_or_else(|| ApiError::not_found("The command result is unavailable."))?;
    Ok(json_response(StatusCode::OK, &result))
}

fn validate_pair_request(request: &PairRequest) -> Result<(), ApiError> {
    let is_link_token = request.invitation.len() == 64
        && request
            .invitation
            .bytes()
            .all(|byte| byte.is_ascii_hexdigit());
    if !is_link_token && normalized_pairing_code(&request.invitation).is_none() {
        return Err(ApiError::bad_request("The invitation is malformed."));
    }
    let name = request.name.trim();
    if name.is_empty() || name.len() > 64 || name.chars().any(char::is_control) {
        return Err(ApiError::bad_request(
            "The device name must be 1 to 64 printable characters.",
        ));
    }
    Ok(())
}

fn validate_command_request(request: &CommandRequest) -> Result<(), ApiError> {
    validate_command_fields(&request.id, &request.control_id, request.value)
        .map_err(|error| ApiError::bad_request(error.message))
}

fn validate_id(value: &str, label: &str) -> Result<(), ApiError> {
    if value.is_empty() || value.len() > 128 || value.chars().any(char::is_control) {
        return Err(ApiError::bad_request(format!("The {label} ID is invalid.")));
    }
    Ok(())
}

fn validate_upgrade(headers: &HeaderMap) -> Result<String, ApiError> {
    let upgrade = single_header(headers, header::UPGRADE)
        .ok_or_else(|| ApiError::bad_request("A WebSocket upgrade is required."))?;
    if !upgrade.eq_ignore_ascii_case("websocket") {
        return Err(ApiError::bad_request("A WebSocket upgrade is required."));
    }
    let connection = single_header(headers, header::CONNECTION)
        .ok_or_else(|| ApiError::bad_request("A WebSocket upgrade is required."))?;
    if !connection
        .split(',')
        .any(|token| token.trim().eq_ignore_ascii_case("upgrade"))
    {
        return Err(ApiError::bad_request("A WebSocket upgrade is required."));
    }
    let version = single_header(headers, header::SEC_WEBSOCKET_VERSION)
        .ok_or_else(|| ApiError::bad_request("WebSocket version 13 is required."))?;
    if version != "13" {
        return Err(ApiError::bad_request("WebSocket version 13 is required."));
    }
    let key = single_header(headers, header::SEC_WEBSOCKET_KEY)
        .ok_or_else(|| ApiError::bad_request("A WebSocket key is required."))?;
    if BASE64
        .decode(key)
        .map(|key| key.len() != 16)
        .unwrap_or(true)
    {
        return Err(ApiError::bad_request("The WebSocket key is invalid."));
    }
    Ok(key.to_string())
}

fn websocket_accept(key: &str) -> String {
    let mut hasher = Sha1::new();
    hasher.update(key.as_bytes());
    hasher.update(WEBSOCKET_GUID.as_bytes());
    BASE64.encode(hasher.digest().bytes())
}

fn cookie_token(headers: &HeaderMap) -> Option<String> {
    let cookie = single_header(headers, header::COOKIE)?;
    let mut found = None;
    for part in cookie.split(';') {
        let mut pair = part.trim().splitn(2, '=');
        let name = pair.next()?.trim();
        let value = pair.next()?.trim();
        if name == COOKIE_NAME {
            if found.is_some() {
                return None;
            }
            if value.len() != 64 || !value.bytes().all(|byte| byte.is_ascii_hexdigit()) {
                return None;
            }
            found = Some(value.to_string());
        }
    }
    found
}

fn single_header<'a>(headers: &'a HeaderMap, name: header::HeaderName) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?;
    if values.next().is_some() {
        return None;
    }
    value.to_str().ok()
}

fn hash_token(token: &str) -> [u8; 32] {
    let digest = Sha256::digest(token.as_bytes());
    let mut hash = [0_u8; 32];
    hash.copy_from_slice(&digest);
    hash
}

const PAIRING_CODE_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/// Six characters from a 32-symbol alphabet, which divides 256, so masking
/// each random byte to five bits is uniform and needs no rejection sampling.
fn random_pairing_code() -> Result<String, ()> {
    let mut code = String::with_capacity(6);
    while code.len() < 6 {
        let mut byte = [0_u8; 1];
        getrandom::fill(&mut byte).map_err(|_| ())?;
        code.push(PAIRING_CODE_ALPHABET[(byte[0] & 31) as usize] as char);
    }
    Ok(code)
}

fn normalized_pairing_code(value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.len() != 6 {
        return None;
    }
    let upper = trimmed.to_ascii_uppercase();
    upper
        .bytes()
        .all(|byte| PAIRING_CODE_ALPHABET.contains(&byte))
        .then_some(upper)
}

fn random_hex(bytes: usize) -> Result<String, ()> {
    let mut buffer = vec![0_u8; bytes];
    getrandom::fill(&mut buffer).map_err(|_| ())?;
    let mut output = String::with_capacity(bytes * 2);
    for byte in buffer {
        write!(&mut output, "{byte:02x}").map_err(|_| ())?;
    }
    Ok(output)
}

fn json_response<T: Serialize>(status: StatusCode, value: &T) -> Response {
    let body = serde_json::to_vec(value)
        .unwrap_or_else(|_| b"{\"error\":\"The response could not be encoded.\"}".to_vec());
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/json"),
    );
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn text_response(status: StatusCode, message: &'static str) -> Response {
    let mut response = Response::new(Body::from(message));
    *response.status_mut() = status;
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/plain; charset=utf-8"),
    );
    response
}

struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn new(status: StatusCode, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }

    fn bad_request(message: impl Into<String>) -> Self {
        Self::new(StatusCode::BAD_REQUEST, message)
    }

    fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(StatusCode::UNAUTHORIZED, message)
    }

    fn forbidden(message: impl Into<String>) -> Self {
        Self::new(StatusCode::FORBIDDEN, message)
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self::new(StatusCode::NOT_FOUND, message)
    }

    fn conflict(message: impl Into<String>) -> Self {
        Self::new(StatusCode::CONFLICT, message)
    }

    fn too_many_requests(message: impl Into<String>) -> Self {
        Self::new(StatusCode::TOO_MANY_REQUESTS, message)
    }

    fn payload_too_large() -> Self {
        Self::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "The request body is too large.",
        )
    }

    fn unavailable(message: impl Into<String>) -> Self {
        Self::new(StatusCode::SERVICE_UNAVAILABLE, message)
    }

    fn internal() -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "The private service could not complete the request.",
        )
    }
}

async fn read_json<T: serde::de::DeserializeOwned>(
    inner: &Inner,
    request: Request,
) -> Result<T, ApiError> {
    let bytes = to_bytes(request.into_body(), inner.limits.max_body_bytes)
        .await
        .map_err(|_| ApiError::payload_too_large())?;
    serde_json::from_slice(&bytes).map_err(|_| ApiError::bad_request("The JSON body is invalid."))
}

async fn load_saved_deck(inner: &Inner) -> Result<DeckSnapshot, ApiError> {
    let snapshot = inner.deck.load().await.map_err(|_| ApiError::internal())?;
    if !snapshot.exists {
        return Err(ApiError::unavailable(
            "The desktop deck has not been saved yet.",
        ));
    }
    Ok(snapshot)
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        json_response(self.status, &json!({ "error": self.message }))
    }
}

async fn fallback(State(inner): State<Arc<Inner>>, uri: Uri) -> Response {
    if uri.path().starts_with("/api/") {
        return ApiError::not_found("Unknown API route.").into_response();
    }
    let Some(path) = public_asset_path(uri.path()) else {
        return text_response(StatusCode::NOT_FOUND, "Not found.");
    };
    let Some(mut asset) = inner.assets.get(&path) else {
        return text_response(StatusCode::NOT_FOUND, "Not found.");
    };
    if path == "index.html" {
        let Ok(html) = String::from_utf8(asset.bytes) else {
            return ApiError::unavailable("The phone app is unavailable in this build.")
                .into_response();
        };
        if !html.contains("data-zdeck-local") {
            return ApiError::unavailable("The phone app is unavailable in this build.")
                .into_response();
        }
        // UI routing only: API authentication still requires an approved device cookie.
        asset.bytes = html
            .replacen("data-zdeck-local", "data-zdeck-remote", 1)
            .into_bytes();
    }
    let mut response = Response::new(Body::from(asset.bytes));
    let mime = HeaderValue::from_str(&asset.mime)
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
    response.headers_mut().insert(header::CONTENT_TYPE, mime);
    response.headers_mut().insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(
            if path.starts_with("assets/") || path.starts_with("icons/") {
                "public, max-age=31536000, immutable"
            } else {
                "no-cache"
            },
        ),
    );
    // Safari may not map connect-src 'self' to the matching WebSocket scheme.
    let socket_origin = inner.origin.replacen("https://", "wss://", 1);
    let policy = PUBLIC_CSP.replace(
        "connect-src 'self';",
        &format!("connect-src 'self' {socket_origin};"),
    );
    let Ok(policy) = HeaderValue::from_str(&policy) else {
        return ApiError::internal().into_response();
    };
    response
        .headers_mut()
        .insert(header::CONTENT_SECURITY_POLICY, policy);
    response
}

fn public_asset_path(path: &str) -> Option<String> {
    if path == "/" || path == "/index.html" {
        return Some("index.html".to_string());
    }
    if path == "/manifest.webmanifest" {
        return Some("manifest.webmanifest".to_string());
    }
    if path == "/sw.js" {
        return Some("sw.js".to_string());
    }
    for prefix in ["/icons/", "/assets/"] {
        if let Some(name) = path.strip_prefix(prefix) {
            if safe_asset_name(name) {
                return Some(format!("{}{name}", prefix.trim_start_matches('/')));
            }
            return None;
        }
    }
    None
}

fn safe_asset_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.contains("..")
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}
