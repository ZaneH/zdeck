//! Dormant native review inbox for asset-bearing schema-3 theme archives.
//!
//! One review at a time lives only in memory here: the captured original ZIP (<= 16 MiB) and its
//! prepared, normalized assets and descriptor (<= 32 MiB). Nothing is written, listed or applied
//! before an explicit [`ThemeAssetReviewInbox::install`] call, and no path, full asset or base64
//! payload is ever serialized in a review view.
//!
//! The review id is a native 128-bit random lowercase-hex token bound to this inbox instance (one
//! app session) and expires after 15 minutes. A generation counter makes a stale preparation
//! completion unable to overwrite a newer review. Install consumes the review into an explicit
//! `Installing` state under the state lock, so cancel and a new preparation are refused while the
//! accepted commit runs instead of racing the disk write; a failed install restores the same
//! review only while it is still current and unexpired.
//!
//! Memory bound: original ZIP (16 MiB) + prepared bytes (32 MiB) + one copied read (<= 32 MiB),
//! plus the preparation layer's own source copy (<= 16 MiB), so a review holds at most 96 MiB.
//! That is a disclosure bound, not a hard cap: the copy on read is deliberate (see `read_asset`).
//!
//! These helpers are dormant native seams for a future main-window command layer. A review id is
//! a selector here, never remote authorization, and every caller must keep its own window/origin
//! guard. Preview resource loaders must pin the exact `review_id` and `descriptor_digest` they
//! were given; neither is a capability to read any other staged or installed file.

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::sync::Mutex;
use zdeck_schema::theme_package::{CustomThemeReference, ThemePackage};

use crate::theme_asset_catalog::CatalogEntry;
use crate::theme_asset_prepare::{
    prepare_theme_archive, PreparedThemeArchive, PreparedThemeDescriptor, MAX_ARCHIVE_BYTES,
    VALIDATOR_VERSION,
};
use crate::theme_store::{ThemeStore, ThemeStoreError};

const MAX_PREPARED_BYTES: usize = 32 * 1024 * 1024;
const MAX_DESCRIPTOR_BYTES: usize = 768 * 1024;
const MAX_ASSETS: usize = 16;
const SESSION_LIFETIME: Duration = Duration::from_secs(15 * 60);

/// Typed, path-free review failures. No opaque id, path or decoder text is carried.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReviewError {
    /// A preparation or an install already owns the review.
    Busy,
    /// The id or hint is not the exact current review.
    Stale,
    /// The current review is past its session lifetime.
    Expired,
    /// The captured bytes, descriptor or asset key do not verify.
    Invalid,
    /// Native preparation, storage or the background task failed.
    Failed,
}

impl ReviewError {
    /// Stable machine code for a future IPC layer.
    pub fn code(self) -> &'static str {
        match self {
            Self::Busy => "busy",
            Self::Stale => "stale",
            Self::Expired => "expired",
            Self::Invalid => "invalid",
            Self::Failed => "failed",
        }
    }

    /// Stable sanitized text; never a path, digest or opaque id.
    pub fn message(self) -> &'static str {
        match self {
            Self::Busy => "Another theme review action is already running.",
            Self::Stale => "That theme review is no longer current.",
            Self::Expired => "That theme review has expired.",
            Self::Invalid => "This theme archive cannot be reviewed.",
            Self::Failed => "Theme review failed.",
        }
    }
}

/// Bounded review metadata. The exact descriptor bytes and normalized assets stay native.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewView {
    pub review_id: String,
    pub package: ThemePackage,
    pub reference: CustomThemeReference,
    pub validator_version: &'static str,
    pub descriptor_digest: String,
    pub descriptor_bytes: usize,
    pub asset_count: usize,
    pub license_text: String,
}

/// One captured and fully prepared review. Immutable once ready, so install and resource reads
/// share it without copying the captured bytes.
#[derive(Debug)]
struct ReviewJob {
    id: String,
    raw: Arc<Vec<u8>>,
    prepared: Arc<PreparedThemeArchive>,
    expires_at: Instant,
}

impl ReviewJob {
    fn expired(&self, now: Instant) -> bool {
        now >= self.expires_at
    }
}

#[derive(Clone)]
enum Slot {
    Empty,
    Preparing { id: String, generation: u64 },
    Ready(Arc<ReviewJob>),
    Installing(Arc<ReviewJob>),
}

struct ReviewState {
    slot: Slot,
    generation: u64,
}

impl ReviewState {
    /// Drop a ready review that is past its lifetime; a running install is left to its own task.
    fn sweep(&mut self, now: Instant) {
        if let Slot::Ready(job) = &self.slot {
            if job.expired(now) {
                self.slot = Slot::Empty;
            }
        }
    }

    /// The exact ready review for an id (and descriptor digest, when given), or a typed refusal.
    /// An expired exact match is cleared and reported as expired; anything else is stale.
    fn ready(
        &mut self,
        review_id: &str,
        descriptor_digest: Option<&str>,
        now: Instant,
    ) -> Result<Arc<ReviewJob>, ReviewError> {
        if let Slot::Ready(job) = &self.slot {
            if job.id == review_id
                && descriptor_digest.is_none_or(|digest| job.prepared.descriptor_digest == digest)
            {
                if job.expired(now) {
                    self.slot = Slot::Empty;
                    return Err(ReviewError::Expired);
                }
                return Ok(job.clone());
            }
        }
        self.sweep(now);
        Err(ReviewError::Stale)
    }
}

/// In-memory review inbox for one app session. Construction performs no I/O.
pub struct ThemeAssetReviewInbox {
    state: Mutex<ReviewState>,
}

struct PendingPreparation {
    inbox: Arc<ThemeAssetReviewInbox>,
    id: Option<String>,
}

impl Drop for PendingPreparation {
    fn drop(&mut self) {
        if let (Some(id), Ok(runtime)) = (self.id.take(), tokio::runtime::Handle::try_current()) {
            let inbox = self.inbox.clone();
            runtime.spawn(async move { let _ = inbox.cancel(&id).await; });
        }
    }
}

impl Default for ThemeAssetReviewInbox {
    fn default() -> Self {
        Self::new()
    }
}

impl ThemeAssetReviewInbox {
    /// No I/O, no global slot, no store: a fresh session holds no review.
    pub fn new() -> Self {
        Self { state: Mutex::new(ReviewState { slot: Slot::Empty, generation: 0 }) }
    }

    /// Capture one caller-supplied ZIP and prepare it under the single global job slot.
    ///
    /// The bytes are bounded before anything else, then the review slot is reserved so a newer
    /// preparation can invalidate a ready review immediately. A completion whose generation is no
    /// longer current is discarded with its raw and prepared bytes and never published.
    pub async fn prepare(self: &Arc<Self>, bytes: Vec<u8>) -> Result<ReviewView, ReviewError> {
        if bytes.is_empty() || bytes.len() > MAX_ARCHIVE_BYTES {
            return Err(ReviewError::Invalid);
        }
        let (id, generation) = self.reserve().await?;
        let mut pending = PendingPreparation { inbox: self.clone(), id: Some(id.clone()) };
        let inbox = self.clone();
        // The job owns cleanup even if its IPC caller disappears during normalization.
        let task = tokio::spawn(async move {
            let prepared = match prepare_theme_archive(&bytes).await {
                Ok(prepared) => prepared,
                Err(message) => {
                    inbox.release(generation).await;
                    return Err(map_preparation_error(message));
                }
            };
            inbox.publish(id, generation, bytes, prepared).await
        });
        let result = task.await.unwrap_or(Err(ReviewError::Failed));
        if result.is_ok() { pending.id = None; }
        result
    }

    /// Validate and publish one prepared result only while its generation is still current.
    async fn publish(
        &self,
        id: String,
        generation: u64,
        raw: Vec<u8>,
        prepared: PreparedThemeArchive,
    ) -> Result<ReviewView, ReviewError> {
        if let Err(error) = validate_prepared(&raw, &prepared) {
            self.release(generation).await;
            return Err(error);
        }
        let view = view_of(&id, &prepared);
        let job = Arc::new(ReviewJob {
            id: id.clone(),
            raw: Arc::new(raw),
            prepared: Arc::new(prepared),
            expires_at: Instant::now() + SESSION_LIFETIME,
        });
        let mut state = self.state.lock().await;
        match &state.slot {
            Slot::Preparing { id: current_id, generation: current_generation }
                if *current_id == id && *current_generation == generation =>
            {
                state.slot = Slot::Ready(job);
                Ok(view)
            }
            // A cancelled or superseded preparation must not publish over the newer review.
            _ => Err(ReviewError::Stale),
        }
    }

    /// Test-only completion seam; production publishes only from [`Self::prepare`].
    #[cfg(test)]
    async fn complete_for_test(
        &self,
        id: String,
        generation: u64,
        raw: Vec<u8>,
        prepared: PreparedThemeArchive,
    ) -> Result<ReviewView, ReviewError> {
        self.publish(id, generation, raw, prepared).await
    }

    /// Drop exactly the current review. An accepted install is not undone; a stale id is refused.
    pub async fn cancel(&self, review_id: &str) -> Result<(), ReviewError> {
        let mut state = self.state.lock().await;
        // An accepted install is committed work: cancel can neither undo nor race it.
        if matches!(state.slot, Slot::Installing(_)) {
            return Err(ReviewError::Busy);
        }
        if matches!(&state.slot, Slot::Preparing { id, .. } if id == review_id) {
            state.slot = Slot::Empty;
            return Ok(());
        }
        state.ready(review_id, None, Instant::now())?;
        state.slot = Slot::Empty;
        Ok(())
    }

    /// Exact descriptor bytes of the live current review, verified against its digest hint.
    pub async fn read_descriptor(
        &self,
        review_id: &str,
        descriptor_digest: &str,
    ) -> Result<Vec<u8>, ReviewError> {
        let job = self.current(review_id, descriptor_digest).await?;
        Ok(job.prepared.descriptor_bytes.clone())
    }

    /// One normalized asset of the live current review, addressed only by its host-assigned
    /// canonical key. Bytes are re-checked against the descriptor row and returned as a copy, so
    /// the review keeps its own bytes for a retry and a caller cannot mutate the staged asset.
    pub async fn read_asset(
        &self,
        review_id: &str,
        descriptor_digest: &str,
        asset_key: &str,
    ) -> Result<Vec<u8>, ReviewError> {
        let job = self.current(review_id, descriptor_digest).await?;
        let row = job
            .prepared
            .descriptor
            .assets
            .iter()
            .find(|row| row.key == asset_key)
            .ok_or(ReviewError::Invalid)?;
        let asset = job
            .prepared
            .assets
            .iter()
            .find(|asset| asset.key == asset_key)
            .ok_or(ReviewError::Invalid)?;
        if asset.bytes.len() != row.bytes || hex(Sha256::digest(&asset.bytes)) != row.digest {
            return Err(ReviewError::Invalid);
        }
        Ok(asset.bytes.clone())
    }

    /// Explicitly install exactly the reviewed native bytes into the catalog.
    ///
    /// The review is consumed into `Installing` before the store is touched, so cancel and a new
    /// preparation are refused rather than racing the commit. The install runs in its own task:
    /// dropping the caller's future cannot strand the state or lose the catalog change
    /// notification. A failure restores the same review for explicit retry only while it is still
    /// current and unexpired; success clears it. No deck is applied and no control is armed.
    pub async fn install(
        self: &Arc<Self>,
        review_id: &str,
        store: Arc<ThemeStore>,
    ) -> Result<CatalogEntry, ReviewError> {
        let job = {
            let mut state = self.state.lock().await;
            if matches!(state.slot, Slot::Installing(_)) {
                return Err(ReviewError::Busy);
            }
            let job = state.ready(review_id, None, Instant::now())?;
            state.slot = Slot::Installing(job.clone());
            job
        };
        let inbox = self.clone();
        let task = tokio::spawn(async move {
            let result = store
                .install_prepared(job.raw.clone(), job.prepared.clone())
                .await
                .map_err(map_store_error);
            let mut state = inbox.state.lock().await;
            if matches!(&state.slot, Slot::Installing(current) if current.id == job.id) {
                state.slot = if result.is_ok() || job.expired(Instant::now()) {
                    Slot::Empty
                } else {
                    Slot::Ready(job)
                };
            }
            result
        });
        task.await.unwrap_or(Err(ReviewError::Failed))
    }

    async fn reserve(&self) -> Result<(String, u64), ReviewError> {
        let mut state = self.state.lock().await;
        state.sweep(Instant::now());
        if matches!(state.slot, Slot::Preparing { .. } | Slot::Installing(_)) {
            return Err(ReviewError::Busy);
        }
        let id = review_id()?;
        state.generation += 1;
        state.slot = Slot::Preparing { id: id.clone(), generation: state.generation };
        Ok((id, state.generation))
    }

    /// Drop our not-yet-published preparation slot, if it is still ours.
    async fn release(&self, generation: u64) {
        let mut state = self.state.lock().await;
        if matches!(&state.slot, Slot::Preparing { generation: current, .. } if *current == generation) {
            state.slot = Slot::Empty;
        }
    }

    /// The exact live ready review behind both opaque id and descriptor digest hint.
    async fn current(
        &self,
        review_id: &str,
        descriptor_digest: &str,
    ) -> Result<Arc<ReviewJob>, ReviewError> {
        let mut state = self.state.lock().await;
        state.ready(review_id, Some(descriptor_digest), Instant::now())
    }

    /// Test-only: publish a ready review from an already-built preparation, so review tests never
    /// run the worker binary through `current_exe`. `ttl` lets a test reach expiry directly.
    #[cfg(test)]
    pub(crate) async fn inject_prepared(
        &self,
        raw: Vec<u8>,
        prepared: PreparedThemeArchive,
        ttl: Duration,
    ) -> ReviewView {
        let id = review_id().expect("test rng");
        let view = view_of(&id, &prepared);
        let job = Arc::new(ReviewJob {
            id,
            raw: Arc::new(raw),
            prepared: Arc::new(prepared),
            expires_at: Instant::now() + ttl,
        });
        let mut state = self.state.lock().await;
        state.generation += 1;
        state.slot = Slot::Ready(job);
        view
    }
}

/// Trust-boundary check after preparation: identity, exact digest and bounded size only.
fn validate_prepared(raw: &[u8], prepared: &PreparedThemeArchive) -> Result<(), ReviewError> {
    let descriptor: &PreparedThemeDescriptor = &prepared.descriptor;
    if raw.is_empty()
        || raw.len() > MAX_ARCHIVE_BYTES
        || descriptor.schema != 1
        || descriptor.validator_version != VALIDATOR_VERSION
        || !descriptor.reference.valid()
        || descriptor.reference.id != descriptor.package.id
        || descriptor.reference.version != descriptor.package.version
        || hex(Sha256::digest(raw)) != descriptor.reference.digest
        || prepared.descriptor_bytes.len() > MAX_DESCRIPTOR_BYTES
        || hex(Sha256::digest(&prepared.descriptor_bytes)) != prepared.descriptor_digest
        || descriptor.assets.len() > MAX_ASSETS
        || prepared.assets.len() != descriptor.assets.len()
    {
        return Err(ReviewError::Invalid);
    }
    let mut total = prepared.descriptor_bytes.len();
    for (index, (row, asset)) in descriptor.assets.iter().zip(&prepared.assets).enumerate() {
        if row.key != format!("a{index}")
            || asset.key != row.key
            || asset.bytes.len() != row.bytes
            || hex(Sha256::digest(&asset.bytes)) != row.digest
        {
            return Err(ReviewError::Invalid);
        }
        total = total.saturating_add(asset.bytes.len());
    }
    if total > MAX_PREPARED_BYTES {
        return Err(ReviewError::Invalid);
    }
    Ok(())
}

fn view_of(id: &str, prepared: &PreparedThemeArchive) -> ReviewView {
    ReviewView {
        review_id: id.to_owned(),
        package: prepared.descriptor.package.clone(),
        reference: prepared.descriptor.reference.clone(),
        validator_version: VALIDATOR_VERSION,
        descriptor_digest: prepared.descriptor_digest.clone(),
        descriptor_bytes: prepared.descriptor_bytes.len(),
        asset_count: prepared.assets.len(),
        license_text: prepared.descriptor.license_text.clone(),
    }
}

fn review_id() -> Result<String, ReviewError> {
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).map_err(|_| ReviewError::Failed)?;
    Ok(hex(random))
}

fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The preparation layer owns its messages; only its busy text is not an input fault.
fn map_preparation_error(message: &'static str) -> ReviewError {
    // shortcut: matches theme_asset_prepare's private ERROR_BUSY text; export that constant if
    // either message changes.
    if message == "Another theme preparation is already running." {
        ReviewError::Busy
    } else {
        ReviewError::Invalid
    }
}

fn map_store_error(error: ThemeStoreError) -> ReviewError {
    match error {
        ThemeStoreError::InvalidPackage { .. }
        | ThemeStoreError::LimitReached { .. }
        | ThemeStoreError::Conflict { .. } => ReviewError::Invalid,
        _ => ReviewError::Failed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::{AtomicU64, Ordering};

    const RAW: &[u8] = include_bytes!("../tests/fixtures/theme-assets/minimal.zip");

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "theme-review-test-{}-{}",
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn inbox() -> Arc<ThemeAssetReviewInbox> {
        Arc::new(ThemeAssetReviewInbox::new())
    }

    /// Poll one future a single time, so a dropped caller can be observed deterministically.
    fn poll_once<F: std::future::Future>(future: std::pin::Pin<&mut F>) -> std::task::Poll<F::Output> {
        struct Noop;
        impl std::task::Wake for Noop {
            fn wake(self: Arc<Self>) {}
        }
        let waker = std::task::Waker::from(Arc::new(Noop));
        let mut context = std::task::Context::from_waker(&waker);
        future.poll(&mut context)
    }

    async fn review() -> (Arc<ThemeAssetReviewInbox>, ReviewView, PreparedThemeArchive) {
        let prepared = crate::theme_store::prepared_fixture();
        let inbox = inbox();
        let view = inbox
            .inject_prepared(RAW.to_vec(), crate::theme_store::prepared_fixture(), SESSION_LIFETIME)
            .await;
        (inbox, view, prepared)
    }

    #[tokio::test]
    async fn dropped_preparation_owner_clears_its_slot_without_cancelling_a_newer_review() {
        let inbox = inbox();
        let (id, _) = inbox.reserve().await.unwrap();
        drop(PendingPreparation { inbox: inbox.clone(), id: Some(id.clone()) });
        tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                if matches!(inbox.state.lock().await.slot, Slot::Empty) { break; }
                tokio::task::yield_now().await;
            }
        }).await.unwrap();
        let (new_id, _) = inbox.reserve().await.unwrap();
        drop(PendingPreparation { inbox: inbox.clone(), id: Some(id) });
        tokio::task::yield_now().await;
        assert!(matches!(&inbox.state.lock().await.slot, Slot::Preparing { id, .. } if *id == new_id));
        inbox.cancel(&new_id).await.unwrap();
    }

    #[tokio::test]
    async fn dropping_the_actual_prepare_future_does_not_strand_the_inbox() {
        let inbox = inbox();
        {
            let preparing = inbox.prepare(RAW.to_vec());
            tokio::pin!(preparing);
            assert!(poll_once(preparing.as_mut()).is_pending());
        }
        tokio::time::timeout(Duration::from_secs(2), async {
            loop {
                if matches!(inbox.state.lock().await.slot, Slot::Empty) { break; }
                tokio::task::yield_now().await;
            }
        }).await.unwrap();
    }

    #[tokio::test]
    async fn constructor_holds_no_review_and_unknown_ids_are_stale() {
        let inbox = inbox();
        assert!(matches!(inbox.read_descriptor("0".repeat(32).as_str(), "hint").await, Err(ReviewError::Stale)));
        assert!(matches!(inbox.cancel(&"0".repeat(32)).await, Err(ReviewError::Stale)));
        assert_eq!(inbox.prepare(vec![0; MAX_ARCHIVE_BYTES + 1]).await.unwrap_err(), ReviewError::Invalid);
        assert_eq!(inbox.prepare(Vec::new()).await.unwrap_err(), ReviewError::Invalid);
    }

    #[tokio::test]
    async fn review_view_is_metadata_only_and_ids_are_lower_hex() {
        let prepared = crate::theme_store::prepared_fixture();
        let (inbox, view, _) = review().await;
        assert_eq!(view.review_id.len(), 32);
        assert!(view.review_id.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        assert_eq!(view.reference, prepared.descriptor.reference);
        assert_eq!(view.descriptor_digest, prepared.descriptor_digest);
        assert_eq!(view.descriptor_bytes, prepared.descriptor_bytes.len());
        assert_eq!(view.asset_count, prepared.assets.len());
        assert_eq!(view.validator_version, VALIDATOR_VERSION);
        let json = serde_json::to_string(&view).unwrap();
        // Only bounded metadata: no asset bytes, digest rows or base64 payload.
        let asset_hex: String = prepared.assets[0].bytes.iter().map(|b| format!("{b:02x}")).collect();
        assert!(!json.contains(&asset_hex));
        assert!(!json.contains("iVBOR"));
        assert!(inbox.cancel(&view.review_id).await.is_ok());
    }

    #[tokio::test]
    async fn reads_require_exact_live_id_hint_and_canonical_key() {
        let (inbox, view, prepared) = review().await;
        let id = &view.review_id;
        let hint = &view.descriptor_digest;

        assert_eq!(inbox.read_descriptor(id, hint).await.unwrap(), prepared.descriptor_bytes);
        assert_eq!(inbox.read_descriptor(&"1".repeat(32), hint).await.unwrap_err(), ReviewError::Stale);
        assert_eq!(inbox.read_descriptor(id, &"1".repeat(64)).await.unwrap_err(), ReviewError::Stale);
        assert_eq!(inbox.read_descriptor(id, "").await.unwrap_err(), ReviewError::Stale);

        let first = inbox.read_asset(id, hint, "a0").await.unwrap();
        assert_eq!(first, prepared.assets[0].bytes);
        // A copy: mutating a response never changes the staged asset.
        let mut copy = first.clone();
        copy[0] ^= 0xff;
        assert_eq!(inbox.read_asset(id, hint, "a0").await.unwrap(), prepared.assets[0].bytes);
        assert_eq!(inbox.read_asset(id, hint, "a1").await.unwrap_err(), ReviewError::Invalid);
        assert_eq!(inbox.read_asset(id, hint, "a00").await.unwrap_err(), ReviewError::Invalid);
        assert_eq!(inbox.read_asset(id, hint, "../assets/x").await.unwrap_err(), ReviewError::Invalid);
        assert_eq!(inbox.read_asset(id, &"1".repeat(64), "a0").await.unwrap_err(), ReviewError::Stale);
    }

    #[tokio::test]
    async fn cancel_clears_only_the_exact_current_review() {
        let (inbox, view, _) = review().await;
        assert_eq!(inbox.cancel(&"1".repeat(32)).await.unwrap_err(), ReviewError::Stale);
        inbox.cancel(&view.review_id).await.unwrap();
        assert_eq!(
            inbox.read_descriptor(&view.review_id, &view.descriptor_digest).await.unwrap_err(),
            ReviewError::Stale
        );
        assert_eq!(inbox.cancel(&view.review_id).await.unwrap_err(), ReviewError::Stale);
    }

    #[tokio::test]
    async fn a_new_preparation_invalidates_the_previous_review_immediately() {
        let prepared = crate::theme_store::prepared_fixture();
        let raw = RAW.to_vec();
        let (inbox, view, _) = review().await;
        // Reservation of the next preparation clears the old review before it can finish.
        let (next_id, generation) = inbox.reserve().await.unwrap();
        assert_eq!(
            inbox.read_descriptor(&view.review_id, &view.descriptor_digest).await.unwrap_err(),
            ReviewError::Stale
        );
        assert_eq!(inbox.cancel(&view.review_id).await.unwrap_err(), ReviewError::Stale);
        // Completing the new preparation publishes only the new id.
        let next = inbox.complete_for_test(next_id, generation, raw, prepared).await.unwrap();
        assert_ne!(next.review_id, view.review_id);
        inbox.cancel(&next.review_id).await.unwrap();
    }

    #[tokio::test]
    async fn stale_completion_cannot_overwrite_a_newer_review() {
        let prepared = crate::theme_store::prepared_fixture();
        let raw = RAW.to_vec();
        let inbox = inbox();
        let (old_id, old_generation) = inbox.reserve().await.unwrap();
        inbox.cancel(&old_id).await.unwrap();
        let (new_id, new_generation) = inbox.reserve().await.unwrap();
        assert!(new_generation > old_generation);
        assert_eq!(
            inbox.complete_for_test(old_id, old_generation, raw.clone(), prepared).await.unwrap_err(),
            ReviewError::Stale
        );
        // The newer preparation still owns the slot and publishes normally.
        let newest = inbox
            .complete_for_test(new_id, new_generation, raw, crate::theme_store::prepared_fixture())
            .await
            .unwrap();
        inbox.cancel(&newest.review_id).await.unwrap();
    }

    #[tokio::test]
    async fn busy_slot_rejects_a_second_preparation_or_install() {
        let (inbox, view, _) = review().await;
        let dir = TempDir::new();
        let store = Arc::new(ThemeStore::new(dir.0.clone()));
        // Poll the accepted install once so its `Installing` state is reached, then leave the
        // caller pending while a second install and a new preparation both try to take the slot.
        let first = inbox.install(&view.review_id, store.clone());
        tokio::pin!(first);
        assert!(poll_once(first.as_mut()).is_pending());
        assert_eq!(
            inbox.install(&view.review_id, store.clone()).await.unwrap_err(),
            ReviewError::Busy
        );
        assert_eq!(inbox.cancel(&view.review_id).await.unwrap_err(), ReviewError::Busy);
        assert_eq!(inbox.prepare(RAW.to_vec()).await.unwrap_err(), ReviewError::Busy);
        assert!(first.await.is_ok());
        assert_eq!(
            inbox.read_descriptor(&view.review_id, &view.descriptor_digest).await.unwrap_err(),
            ReviewError::Stale
        );
    }

    #[tokio::test]
    async fn expired_review_is_dropped_without_fallback() {
        let dir = TempDir::new();
        let store = Arc::new(ThemeStore::new(dir.0.clone()));
        let (inbox, view, _) = review_with_ttl(Duration::ZERO).await;
        // An expired exact review is reported, then cleared: no fallback to a read or install.
        assert_eq!(
            inbox.install(&view.review_id, store.clone()).await.unwrap_err(),
            ReviewError::Expired
        );
        assert_eq!(
            inbox.read_descriptor(&view.review_id, &view.descriptor_digest).await.unwrap_err(),
            ReviewError::Stale
        );
        assert_eq!(inbox.cancel(&view.review_id).await.unwrap_err(), ReviewError::Stale);
        // Nothing was installed.
        assert!(store.catalog_summary().await.unwrap().themes.is_empty());
    }

    #[tokio::test]
    async fn install_commits_exact_reviewed_bytes_and_clears_the_review() {
        let dir = TempDir::new();
        let store = Arc::new(ThemeStore::new(dir.0.clone()));
        let (inbox, view, prepared) = review().await;
        let entry = inbox.install(&view.review_id, store.clone()).await.unwrap();
        assert_eq!(entry.reference, prepared.descriptor.reference);
        assert_eq!(entry.raw_bytes, RAW.len());
        assert_eq!(entry.format, crate::theme_asset_catalog::IndexFormat::Archive);
        let summary = store.catalog_summary().await.unwrap();
        assert_eq!(summary.themes.len(), 1);
        assert_eq!(summary.themes[0].availability, crate::theme_store::ThemeAvailability::Ready);
        assert_eq!(
            summary.themes[0].descriptor_hint.as_ref().unwrap().descriptor_digest,
            view.descriptor_digest
        );
        // Success clears the review; a repeat install is stale and never a second commit.
        assert_eq!(
            inbox.install(&view.review_id, store).await.unwrap_err(),
            ReviewError::Stale
        );
    }

    #[tokio::test]
    async fn failed_install_restores_the_same_review_for_explicit_retry() {
        let dir = TempDir::new();
        std::fs::write(dir.0.join("themes.v2.json"), b"{not a catalog").unwrap();
        let store = Arc::new(ThemeStore::new(dir.0.clone()));
        let (inbox, view, _) = review().await;
        assert_eq!(
            inbox.install(&view.review_id, store.clone()).await.unwrap_err(),
            ReviewError::Failed
        );
        // Same id, same digest, still readable for a retry; the slot was not stranded.
        assert_eq!(
            inbox.read_descriptor(&view.review_id, &view.descriptor_digest).await.unwrap().len(),
            view.descriptor_bytes
        );
        assert_eq!(
            inbox.install(&view.review_id, store.clone()).await.unwrap_err(),
            ReviewError::Failed
        );
        inbox.cancel(&view.review_id).await.unwrap();
    }

    #[tokio::test]
    async fn dropping_a_caller_cannot_strand_installing() {
        let dir = TempDir::new();
        let store = Arc::new(ThemeStore::new(dir.0.clone()));
        let (inbox, view, _) = review().await;
        let id = view.review_id.clone();
        let digest = view.descriptor_digest.clone();
        {
            let inbox = inbox.clone();
            // A future that is dropped before it can observe completion.
            let installing = inbox.install(&id, store.clone());
            tokio::pin!(installing);
            assert!(poll_once(installing.as_mut()).is_pending());
        }
        // The owned task still finishes the accepted install and clears the review.
        for _ in 0..100 {
            if inbox.read_descriptor(&id, &digest).await.is_err()
                && store.catalog_summary().await.unwrap().themes.len() == 1
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_eq!(store.catalog_summary().await.unwrap().themes.len(), 1);
        assert_eq!(inbox.read_descriptor(&id, &digest).await.unwrap_err(), ReviewError::Stale);
        assert_eq!(inbox.cancel(&id).await.unwrap_err(), ReviewError::Stale);
    }

    async fn review_with_ttl(ttl: Duration) -> (Arc<ThemeAssetReviewInbox>, ReviewView, PreparedThemeArchive) {
        let prepared = crate::theme_store::prepared_fixture();
        let inbox = inbox();
        let view = inbox
            .inject_prepared(RAW.to_vec(), crate::theme_store::prepared_fixture(), ttl)
            .await;
        (inbox, view, prepared)
    }
}
