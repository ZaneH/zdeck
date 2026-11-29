//! Internal index engine for the app's one theme catalog.
//!
//! ```text
//! <app-data>/themes.v2.json                          # sole commit point, schema 2
//! <app-data>/theme-assets/raw/<digest>.json          # exact JSON theme source bytes
//! <app-data>/theme-assets/raw/<digest>.zip           # exact archive ZIP bytes
//! <app-data>/theme-assets/prepared/<digest>/<version>.<descriptorDigest>/   # batch 2 only
//! <app-data>/.index-<32 lowercase hex>.tmp
//! ```
//!
//! This is the engine `ThemeStore` owns; it is not a second authority. The index is a strict
//! schema-2 document with one mixed row per installed package (`format`, `rawBytes`, and an
//! optional prepared generation). It names no path, so a renderer, reference or digest cannot
//! address a file directly: every read goes through an entry this module validated, and the
//! object layer verifies hashes again.
//!
//! `import_raw` and `install` are each one bounded transaction under the single mutation lock:
//! count/size quota checks happen before any disk work, raw (and for schema-3 prepared) objects
//! are published first, stored objects are read back and checked against the entry, and only then
//! is the index replaced atomically. `commit_migrated` does the same for the first schema-1 to
//! schema-2 migration. A failure before the index commit leaves the previous index bytes
//! untouched and adds only unreachable objects; there is no immediate object deletion, so this
//! layer has no garbage collection yet.
//!
//! `install` (a prepared schema-3 archive) stays compiled and tested but is not reachable from a
//! command in this batch: the installed-theme wire shape has no descriptor field yet. Schema-3
//! activation arrives with the DTO transition.
//!
//! All methods are synchronous and do file I/O; callers must run them on `spawn_blocking`, never
//! on the GUI thread. Mutations take an in-process mutex; it is never held across an `.await`
//! because no method here is async.
//!
//! Path safety reuses the house pattern of `theme_asset_store`: the root and its children must be
//! real directories, a file must be a regular file, and symlinks/Windows reparse points are
//! refused by `symlink_metadata` checks around `create_new`/rename. That is not a race-free
//! `openat`/`O_NOFOLLOW` guarantee against a same-user process rewriting the tree, and ancestors
//! above the root (the OS app-data path, which may itself be a symlink on macOS) are not policed.

use std::error::Error;
use std::fmt;
use std::fs::{File, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use zdeck_plugin_host::theme_asset_archive::{inspect_asset_theme_archive, MAX_ARCHIVE_BYTES};
use zdeck_schema::theme_package::{CustomThemeReference, ThemePackage};

use crate::theme_asset_prepare::{PreparedThemeArchive, VALIDATOR_VERSION};
use crate::theme_asset_store::{RawKind, ThemeAssetBytes, ThemeAssetObjects, ThemeAssetStoreError};

/// Exact index file name below the native-owned app-data root.
pub const INDEX_FILE_NAME: &str = "themes.v2.json";
/// Object layer directory name below the same root.
pub const OBJECTS_DIR_NAME: &str = "theme-assets";
/// Exact index schema this module reads and writes.
pub const CATALOG_SCHEMA: u32 = 2;
/// User theme count and catalog index budget from the plan (§3 fixed limits).
pub const MAX_CATALOG_ENTRIES: usize = 16;
pub const MAX_INDEX_BYTES: usize = 256 * 1024;
/// Steady-state budgets across one catalog. Per-declaration bytes are summed without any
/// content-addressed sharing discount, matching the prepared descriptor rows.
pub const MAX_RAW_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_PREPARED_BYTES: u64 = 128 * 1024 * 1024;
pub const MAX_DESCRIPTOR_CACHE_BYTES: u64 = 16 * 1024 * 1024;

// Same value as the preparation layer's descriptor budget; kept local because that constant is
// private to `theme_asset_prepare`.
const MAX_DESCRIPTOR_BYTES: usize = 768 * 1024;
const MAX_ASSETS: usize = 16;
const MAX_TOTAL_ASSET_BYTES: u64 = 32 * 1024 * 1024;
const MAX_VALIDATOR_VERSION_BYTES: usize = 32;
const TEMP_PREFIX: &str = ".index-";

/// Typed, path-free failures. Nothing here reproduces stored bytes or parser diagnostics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeAssetCatalogError {
    /// A reference, digest or identity is malformed or inconsistent.
    InvalidInput,
    /// An entry, quota or serialized index exceeded a bounded limit.
    TooLarge,
    /// The index entry or one of its objects is absent.
    Unavailable,
    /// The index or a stored object does not parse or verify.
    Corrupt,
    /// The prepared generation belongs to another validator build and must be re-prepared.
    Stale,
    /// The same package id and version is installed with a different digest.
    Conflict,
    /// A trusted caller reported the package as still referenced, so removal is refused.
    InUse,
    /// A filesystem operation this layer performed failed.
    Io,
    /// A root, directory, index or temporary file is a link, reparse point or wrong type.
    UnsafePath,
    /// The catalog mutation lock is poisoned.
    Locked,
    /// The OS random number generator failed, so a temporary name cannot be trusted.
    Rng,
}

impl ThemeAssetCatalogError {
    /// Stable machine code for callers and logs.
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidInput => "invalid_input",
            Self::TooLarge => "too_large",
            Self::Unavailable => "unavailable",
            Self::Corrupt => "corrupt",
            Self::Stale => "stale",
            Self::Conflict => "conflict",
            Self::InUse => "in_use",
            Self::Io => "io",
            Self::UnsafePath => "unsafe_path",
            Self::Locked => "locked",
            Self::Rng => "rng",
        }
    }

    /// Stable user-facing text. Never a path or a decoder diagnostic.
    pub fn message(self) -> &'static str {
        match self {
            Self::InvalidInput => "The theme catalog entry is not valid.",
            Self::TooLarge => "The theme catalog exceeds its size limit.",
            Self::Unavailable => "The theme catalog entry is unavailable.",
            Self::Corrupt => "A stored theme catalog entry does not verify.",
            Self::Stale => "This theme must be prepared again for the current validator.",
            Self::Conflict => "Another theme with this id and version is already installed.",
            Self::InUse => "This theme is still used by a saved deck.",
            Self::Io => "The theme catalog storage failed.",
            Self::UnsafePath => "The theme catalog must be a regular native-owned file.",
            Self::Locked => "The theme catalog is busy.",
            Self::Rng => "Could not create a secure theme catalog staging file.",
        }
    }
}

impl fmt::Display for ThemeAssetCatalogError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.message())
    }
}

impl Error for ThemeAssetCatalogError {}

impl From<ThemeAssetStoreError> for ThemeAssetCatalogError {
    fn from(error: ThemeAssetStoreError) -> Self {
        match error {
            ThemeAssetStoreError::InvalidInput => Self::InvalidInput,
            ThemeAssetStoreError::TooLarge => Self::TooLarge,
            ThemeAssetStoreError::Unavailable => Self::Unavailable,
            ThemeAssetStoreError::Corrupt => Self::Corrupt,
            ThemeAssetStoreError::Io => Self::Io,
            ThemeAssetStoreError::UnsafePath => Self::UnsafePath,
            ThemeAssetStoreError::Locked => Self::Locked,
            ThemeAssetStoreError::Rng => Self::Rng,
        }
    }
}

/// Which authoritative raw format an index row stores.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum IndexFormat {
    Json,
    Archive,
}

impl IndexFormat {
    /// Object-layer kind and therefore the raw extension and per-object bound.
    pub fn raw_kind(self) -> RawKind {
        match self {
            Self::Json => RawKind::Json,
            Self::Archive => RawKind::Zip,
        }
    }
}

/// Prepared generation metadata. Batch 2 only; batch 1 rows carry `prepared: null`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogPrepared {
    pub validator_version: String,
    pub descriptor_digest: String,
    pub descriptor_bytes: usize,
    pub asset_bytes: usize,
}

/// One committed catalog entry. Field order is serialization order; unknown and duplicate keys
/// are refused on read, and metadata types are the existing strict schema types.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CatalogEntry {
    pub package: ThemePackage,
    pub reference: CustomThemeReference,
    pub format: IndexFormat,
    pub raw_bytes: usize,
    pub prepared: Option<CatalogPrepared>,
}

/// One validated raw row for the first schema-1 to schema-2 migration.
pub struct CatalogImport {
    pub kind: RawKind,
    pub raw: Vec<u8>,
    pub package: ThemePackage,
    pub reference: CustomThemeReference,
}

/// Per-package readiness, so one bad package never hides the good rows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Availability {
    Ready,
    Unavailable(ThemeAssetCatalogError),
}

/// A list row: the trusted index metadata plus whether it is usable right now.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogSummary {
    pub entry: CatalogEntry,
    pub availability: Availability,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CatalogIndex {
    schema: u32,
    themes: Vec<CatalogEntry>,
}

impl CatalogIndex {
    fn empty() -> Self {
        Self { schema: CATALOG_SCHEMA, themes: Vec::new() }
    }
}

/// Strict catalog over one native-owned app-data root.
pub struct ThemeAssetCatalog {
    root: PathBuf,
    index_path: PathBuf,
    objects: ThemeAssetObjects,
    write_lock: Mutex<()>,
    #[cfg(test)]
    fail_index_commit: std::sync::atomic::AtomicBool,
}

impl ThemeAssetCatalog {
    /// Fixed owned paths; construction performs no I/O and creates nothing.
    pub fn new(native_owned_appdata_root: PathBuf) -> Self {
        Self {
            index_path: native_owned_appdata_root.join(INDEX_FILE_NAME),
            objects: ThemeAssetObjects::new(native_owned_appdata_root.join(OBJECTS_DIR_NAME)),
            root: native_owned_appdata_root,
            write_lock: Mutex::new(()),
            #[cfg(test)]
            fail_index_commit: std::sync::atomic::AtomicBool::new(false),
        }
    }

    /// Register one already-prepared schema-3 archive after an explicit install call.
    ///
    /// Idempotent for an exact duplicate: the objects are re-verified (and re-published only if
    /// missing) and the index is not rewritten. A different digest for the same id+version is a
    /// `Conflict`. Failures never overwrite a previous index or a healthy object.
    pub fn install(
        &self,
        original_zip: &[u8],
        prepared: &PreparedThemeArchive,
    ) -> Result<CatalogEntry, ThemeAssetCatalogError> {
        let entry = entry_from(original_zip, prepared)?;
        let _guard = self.write_lock.lock().map_err(|_| ThemeAssetCatalogError::Locked)?;
        let index = self.read_index()?;

        if let Some(existing) = index.themes.iter().find(|stored| {
            stored.reference.id == entry.reference.id && stored.reference.version == entry.reference.version
        }) {
            if existing.reference != entry.reference
                || existing.package != entry.package
                || existing.raw_bytes != entry.raw_bytes
                || existing.format != IndexFormat::Archive
            {
                return Err(ThemeAssetCatalogError::Conflict);
            }
            if *existing == entry {
                // Exact duplicates verify objects without rewriting the committed index.
                self.objects.publish(original_zip, prepared)?;
                self.verify_stored(&entry, original_zip)?;
                return Ok(existing.clone());
            }
            // A new validator generation changes the descriptor, never the original identity.
            let mut next = index.themes.clone();
            *next.iter_mut().find(|stored| stored.reference == entry.reference).unwrap() = entry.clone();
            within_limits(&next)?;
            let next = CatalogIndex { schema: CATALOG_SCHEMA, themes: next };
            if serde_json::to_vec(&next).map_err(|_| ThemeAssetCatalogError::InvalidInput)?.len() > MAX_INDEX_BYTES {
                return Err(ThemeAssetCatalogError::TooLarge);
            }
            self.objects.publish(original_zip, prepared)?;
            self.verify_stored(&entry, original_zip)?;
            self.commit_index(&next)?;
            return Ok(entry);
        }

        let mut next = index.themes;
        next.push(entry.clone());
        within_limits(&next)?;
        let next_index = CatalogIndex { schema: CATALOG_SCHEMA, themes: next };
        // The serialized index budget is also checked before any disk work, so an oversized index
        // cannot leave new objects behind.
        if serde_json::to_vec(&next_index).map_err(|_| ThemeAssetCatalogError::InvalidInput)?.len()
            > MAX_INDEX_BYTES
        {
            return Err(ThemeAssetCatalogError::TooLarge);
        }

        self.objects.publish(original_zip, prepared)?;
        self.verify_stored(&entry, original_zip)?;
        self.commit_index(&next_index)?;
        Ok(entry)
    }

    /// Register one exact raw source row (JSON or ZIP). This is the batch-1 install path.
    ///
    /// The caller owns format policy and has already parsed and bounded the source; this method
    /// re-derives the digest, checks the one id+version namespace and quota, publishes and verifies
    /// the raw object, then commits the index last. An exact duplicate verifies without an index
    /// rewrite; a different digest for the same id+version is `Conflict`.
    pub fn import_raw(
        &self,
        kind: RawKind,
        raw: &[u8],
        package: ThemePackage,
        reference: CustomThemeReference,
    ) -> Result<(CatalogEntry, bool), ThemeAssetCatalogError> {
        let format = match kind {
            RawKind::Json => IndexFormat::Json,
            RawKind::Zip => IndexFormat::Archive,
        };
        if raw.is_empty() || raw.len() > kind.max_bytes() {
            return Err(ThemeAssetCatalogError::TooLarge);
        }
        if hex64_of(raw) != reference.digest {
            return Err(ThemeAssetCatalogError::InvalidInput);
        }
        let entry = CatalogEntry { package, reference, format, raw_bytes: raw.len(), prepared: None };
        validate_entry(&entry)?;

        let _guard = self.write_lock.lock().map_err(|_| ThemeAssetCatalogError::Locked)?;
        let index = self.read_index()?;
        if let Some(existing) = index.themes.iter().find(|stored| {
            stored.reference.id == entry.reference.id && stored.reference.version == entry.reference.version
        }) {
            if existing.reference == entry.reference
                && existing.package == entry.package
                && existing.format == entry.format
                && existing.raw_bytes == entry.raw_bytes
            {
                self.objects.publish_raw(kind, raw)?;
                self.verify_raw_stored(&entry, raw)?;
                return Ok((existing.clone(), false));
            }
            return Err(ThemeAssetCatalogError::Conflict);
        }

        let mut themes = index.themes;
        themes.push(entry.clone());
        within_limits(&themes)?;
        let next = CatalogIndex { schema: CATALOG_SCHEMA, themes };
        // Checked before any disk work so an oversized index leaves no new object behind.
        if serde_json::to_vec(&next).map_err(|_| ThemeAssetCatalogError::InvalidInput)?.len() > MAX_INDEX_BYTES {
            return Err(ThemeAssetCatalogError::TooLarge);
        }
        self.objects.publish_raw(kind, raw)?;
        self.verify_raw_stored(&entry, raw)?;
        self.commit_index(&next)?;
        Ok((entry, true))
    }

    /// Commit the first migration from schema 1 in one transaction.
    ///
    /// Every row is validated and the next index bounded before any object is published, all raw
    /// objects are published and read back byte-exact, and the index is written last. If an index
    /// already exists this is a no-op (`Ok(false)`): the older migration input is never merged into
    /// it. Used only by `ThemeStore`'s legacy adapter.
    pub fn commit_migrated(
        &self,
        imports: &[CatalogImport],
    ) -> Result<bool, ThemeAssetCatalogError> {
        let mut themes = Vec::with_capacity(imports.len());
        let mut references = std::collections::HashSet::with_capacity(imports.len());
        for import in imports {
            let format = match import.kind {
                RawKind::Json => IndexFormat::Json,
                RawKind::Zip => IndexFormat::Archive,
            };
            if import.raw.is_empty() || import.raw.len() > import.kind.max_bytes() {
                return Err(ThemeAssetCatalogError::TooLarge);
            }
            if hex64_of(&import.raw) != import.reference.digest {
                return Err(ThemeAssetCatalogError::InvalidInput);
            }
            let entry = CatalogEntry {
                package: import.package.clone(),
                reference: import.reference.clone(),
                format,
                raw_bytes: import.raw.len(),
                prepared: None,
            };
            validate_entry(&entry)?;
            if !references.insert((entry.reference.id.clone(), entry.reference.version.clone())) {
                return Err(ThemeAssetCatalogError::Corrupt);
            }
            themes.push(entry);
        }
        within_limits(&themes)?;
        let next = CatalogIndex { schema: CATALOG_SCHEMA, themes };
        if serde_json::to_vec(&next).map_err(|_| ThemeAssetCatalogError::InvalidInput)?.len() > MAX_INDEX_BYTES {
            return Err(ThemeAssetCatalogError::TooLarge);
        }

        let _guard = self.write_lock.lock().map_err(|_| ThemeAssetCatalogError::Locked)?;
        if self.index_present()? {
            return Ok(false);
        }
        for import in imports {
            self.objects.publish_raw(import.kind, &import.raw)?;
        }
        for entry in &next.themes {
            let import = imports
                .iter()
                .find(|import| import.reference == entry.reference)
                .ok_or(ThemeAssetCatalogError::Corrupt)?;
            self.verify_raw_stored(entry, &import.raw)?;
        }
        self.commit_index(&next)?;
        Ok(true)
    }

    /// Every authoritative entry, validated as one index.
    pub fn entries(&self) -> Result<Vec<CatalogEntry>, ThemeAssetCatalogError> {
        Ok(self.read_index()?.themes)
    }

    /// Whether the schema-2 index exists, independent of its contents. A corrupt index still
    /// counts as existing so a migration never falls back to the legacy file.
    pub fn has_index(&self) -> Result<bool, ThemeAssetCatalogError> {
        self.index_present()
    }

    /// Exact raw source bytes of one entry, verified against its committed byte count.
    pub fn read_entry_raw(&self, entry: &CatalogEntry) -> Result<Vec<u8>, ThemeAssetCatalogError> {
        let bytes = self.objects.read_raw(entry.format.raw_kind(), &entry.reference.digest)?;
        if bytes.len() != entry.raw_bytes {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        Ok(bytes)
    }

    /// Every authoritative entry with a per-package availability row.
    ///
    /// An unreadable or corrupt index is a visible error, never an empty catalog. A ready row
    /// re-hashes and re-inspects its original archive metadata and re-verifies its descriptor
    /// bytes; fonts and images are not decoded here and there is no raw-input fallback.
    pub fn list(&self) -> Result<Vec<CatalogSummary>, ThemeAssetCatalogError> {
        let index = self.read_index()?;
        Ok(index
            .themes
            .into_iter()
            .map(|entry| CatalogSummary {
                availability: match self.check_ready(&entry) {
                    Ok(()) => Availability::Ready,
                    Err(error) => Availability::Unavailable(error),
                },
                entry,
            })
            .collect())
    }

    /// Exact-reference lookup for a resource owner. Returns no path and grants no read by digest
    /// alone: callers pass the returned entry to the read methods below.
    pub fn resolve(
        &self,
        reference: &CustomThemeReference,
        validator_version: &str,
        descriptor_digest: &str,
    ) -> Result<CatalogEntry, ThemeAssetCatalogError> {
        if !reference.valid() || !is_hex64(descriptor_digest) {
            return Err(ThemeAssetCatalogError::InvalidInput);
        }
        let index = self.read_index()?;
        let entry = index
            .themes
            .iter()
            .find(|stored| stored.reference == *reference)
            .cloned()
            .ok_or(ThemeAssetCatalogError::Unavailable)?;
        let prepared = entry.prepared.as_ref().ok_or(ThemeAssetCatalogError::Unavailable)?;
        if prepared.validator_version != VALIDATOR_VERSION || validator_version != prepared.validator_version {
            return Err(ThemeAssetCatalogError::Stale);
        }
        if prepared.descriptor_digest != descriptor_digest {
            return Err(ThemeAssetCatalogError::Unavailable);
        }
        Ok(entry)
    }

    /// Exact serialized descriptor for a resolved entry, verified against its digest.
    ///
    /// Reads recheck the index at entry, not under the mutation lock: concurrent removal may
    /// unlist an entry while this call finishes reading retained objects. This is only a
    /// call-scoped read lease, never permission for activation or a subsequent request.
    pub fn read_descriptor(&self, entry: &CatalogEntry) -> Result<Vec<u8>, ThemeAssetCatalogError> {
        self.require_current(entry)?;
        let prepared = entry.prepared.as_ref().ok_or(ThemeAssetCatalogError::Unavailable)?;
        if prepared.validator_version != VALIDATOR_VERSION {
            return Err(ThemeAssetCatalogError::Stale);
        }
        let bytes = self
            .objects
            .read_descriptor(&entry.reference.digest, &prepared.descriptor_digest)?;
        if bytes.len() != prepared.descriptor_bytes {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        Ok(bytes)
    }

    /// One normalized asset of a resolved entry, with the MIME type from the verified descriptor.
    pub fn read_asset(
        &self,
        entry: &CatalogEntry,
        asset_digest: &str,
    ) -> Result<ThemeAssetBytes, ThemeAssetCatalogError> {
        self.require_current(entry)?;
        let prepared = entry.prepared.as_ref().ok_or(ThemeAssetCatalogError::Unavailable)?;
        if prepared.validator_version != VALIDATOR_VERSION {
            return Err(ThemeAssetCatalogError::Stale);
        }
        Ok(self.objects.read_asset(
            &entry.reference.digest,
            &prepared.descriptor_digest,
            asset_digest,
        )?)
    }

    /// Exact raw source bytes for export: no decode, decompression, repack or inspection.
    /// The digest and the committed byte count are still verified first.
    pub fn read_original(&self, entry: &CatalogEntry) -> Result<Vec<u8>, ThemeAssetCatalogError> {
        self.require_current(entry)?;
        self.read_entry_raw(entry)
    }

    /// Remove the index entry first, then leave its objects unreachable for a future GC stage.
    ///
    /// `referenced` is the trusted caller's current saved-deck reference snapshot, rechecked by
    /// that caller; an id+version match blocks removal (`InUse`) even when the digest differs, so
    /// a damaged deck cannot have its package retired. An absent entry is idempotent (`Ok(false)`).
    /// A different digest committed for the same id+version is a visible `Stale`, not a no-op.
    pub fn remove(
        &self,
        reference: &CustomThemeReference,
        referenced: &[CustomThemeReference],
    ) -> Result<bool, ThemeAssetCatalogError> {
        if !reference.valid() {
            return Err(ThemeAssetCatalogError::InvalidInput);
        }
        if referenced
            .iter()
            .any(|used| used.id == reference.id && used.version == reference.version)
        {
            return Err(ThemeAssetCatalogError::InUse);
        }
        let _guard = self.write_lock.lock().map_err(|_| ThemeAssetCatalogError::Locked)?;
        let index = self.read_index()?;
        let Some(position) = index.themes.iter().position(|stored| stored.reference == *reference) else {
            return if index
                .themes
                .iter()
                .any(|stored| stored.reference.id == reference.id && stored.reference.version == reference.version)
            {
                Err(ThemeAssetCatalogError::Stale)
            } else {
                Ok(false)
            };
        };
        let mut themes = index.themes;
        themes.remove(position);
        self.commit_index(&CatalogIndex { schema: CATALOG_SCHEMA, themes })?;
        Ok(true)
    }

    /// Test-only fault injection: fail the next index commit after its temporary file is written.
    #[cfg(test)]
    pub(crate) fn fail_next_index_commit(&self) {
        self.fail_index_commit.store(true, std::sync::atomic::Ordering::SeqCst);
    }

    fn require_current(&self, entry: &CatalogEntry) -> Result<(), ThemeAssetCatalogError> {
        let index = self.read_index()?;
        if index.themes.iter().any(|stored| stored == entry) {
            return Ok(());
        }
        // An entry the caller still holds from an older commit: the package is still installed but
        // this generation is no longer current, so ask for a re-prepared descriptor instead of
        // reporting a missing package.
        if index.themes.iter().any(|stored| stored.reference == entry.reference) {
            return Err(ThemeAssetCatalogError::Stale);
        }
        Err(ThemeAssetCatalogError::Unavailable)
    }

    /// Original source validation plus prepared-cache verification, without decoding any asset.
    fn check_ready(&self, entry: &CatalogEntry) -> Result<(), ThemeAssetCatalogError> {
        let Some(prepared) = entry.prepared.as_ref() else {
            // Batch-1 rows have no prepared generation; only their raw object is authoritative.
            self.read_entry_raw(entry)?;
            return Ok(());
        };
        if prepared.validator_version != VALIDATOR_VERSION {
            // No older generation is served as a fallback; a worker re-preparation is required.
            return Err(ThemeAssetCatalogError::Stale);
        }
        let original = self.objects.read_original(&entry.reference.digest)?;
        if original.len() != entry.raw_bytes {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        let inspected = inspect_asset_theme_archive(&original).map_err(|_| ThemeAssetCatalogError::Corrupt)?;
        if inspected.digest != entry.reference.digest || inspected.package != entry.package {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        let descriptor = self
            .objects
            .read_descriptor(&entry.reference.digest, &prepared.descriptor_digest)?;
        if descriptor.len() != prepared.descriptor_bytes {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        // Declared asset count and the descriptor's normalized rows must agree.
        if verify_descriptor(entry, &descriptor)? != inspected.assets.len() {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        let value: Value = serde_json::from_slice(&descriptor).map_err(|_| ThemeAssetCatalogError::Corrupt)?;
        for row in value["assets"].as_array().ok_or(ThemeAssetCatalogError::Corrupt)? {
            let digest = row["digest"].as_str().ok_or(ThemeAssetCatalogError::Corrupt)?;
            self.objects.read_asset(&entry.reference.digest, &prepared.descriptor_digest, digest)?;
        }
        Ok(())
    }

    /// Read back what was just published and compare it with the entry fields.
    fn verify_stored(
        &self,
        entry: &CatalogEntry,
        original_zip: &[u8],
    ) -> Result<(), ThemeAssetCatalogError> {
        self.verify_raw_stored(entry, original_zip)?;
        let prepared = entry.prepared.as_ref().ok_or(ThemeAssetCatalogError::Corrupt)?;
        let descriptor = self
            .objects
            .read_descriptor(&entry.reference.digest, &prepared.descriptor_digest)?;
        if descriptor.len() != prepared.descriptor_bytes {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        verify_descriptor(entry, &descriptor).map(|_| ())
    }

    fn verify_raw_stored(
        &self,
        entry: &CatalogEntry,
        raw: &[u8],
    ) -> Result<(), ThemeAssetCatalogError> {
        let stored = self.read_entry_raw(entry)?;
        if stored != raw {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        Ok(())
    }

    /// Existing index path, refusing links and non-files. Missing root or index is `false`.
    fn index_present(&self) -> Result<bool, ThemeAssetCatalogError> {
        match std::fs::symlink_metadata(&self.root) {
            Ok(meta) => require_real_dir(&meta)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(ThemeAssetCatalogError::Io),
        }
        match std::fs::symlink_metadata(&self.index_path) {
            Ok(meta) if is_link_like(&meta) || !meta.is_file() => {
                Err(ThemeAssetCatalogError::UnsafePath)
            }
            Ok(_) => Ok(true),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(_) => Err(ThemeAssetCatalogError::Io),
        }
    }

    fn read_index(&self) -> Result<CatalogIndex, ThemeAssetCatalogError> {
        match std::fs::symlink_metadata(&self.root) {
            Ok(meta) => require_real_dir(&meta)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(CatalogIndex::empty())
            }
            Err(_) => return Err(ThemeAssetCatalogError::Io),
        }
        let meta = match std::fs::symlink_metadata(&self.index_path) {
            Ok(meta) => meta,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(CatalogIndex::empty())
            }
            Err(_) => return Err(ThemeAssetCatalogError::Io),
        };
        if is_link_like(&meta) || !meta.is_file() {
            return Err(ThemeAssetCatalogError::UnsafePath);
        }
        // A committed index must fit its own budget; an oversized file is corrupt, not a quota.
        if meta.len() > MAX_INDEX_BYTES as u64 {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        let file = File::open(&self.index_path).map_err(|_| ThemeAssetCatalogError::Io)?;
        let mut bytes = Vec::with_capacity(meta.len() as usize);
        file.take(MAX_INDEX_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| ThemeAssetCatalogError::Io)?;
        if bytes.len() > MAX_INDEX_BYTES {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        let index: CatalogIndex =
            serde_json::from_slice(&bytes).map_err(|_| ThemeAssetCatalogError::Corrupt)?;
        if index.schema != CATALOG_SCHEMA {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        let mut references = std::collections::HashSet::with_capacity(index.themes.len());
        let mut digests = std::collections::HashSet::with_capacity(index.themes.len());
        for entry in &index.themes {
            validate_entry(entry)?;
            if !references.insert((entry.reference.id.clone(), entry.reference.version.clone()))
                || !digests.insert(entry.reference.digest.clone())
            {
                return Err(ThemeAssetCatalogError::Corrupt);
            }
        }
        within_limits(&index.themes)?;
        Ok(index)
    }

    /// Publish the index with one same-parent rename over the destination.
    ///
    /// A temporary file is created exclusively under a native random 128-bit name, fully written
    /// and fsynced, and only then renamed. Directory sync failure is ignored (house pattern) and
    /// proves nothing about power-loss durability.
    fn commit_index(&self, index: &CatalogIndex) -> Result<(), ThemeAssetCatalogError> {
        let bytes = serde_json::to_vec(index).map_err(|_| ThemeAssetCatalogError::InvalidInput)?;
        if bytes.len() > MAX_INDEX_BYTES {
            return Err(ThemeAssetCatalogError::TooLarge);
        }
        self.ensure_root()?;
        match std::fs::symlink_metadata(&self.index_path) {
            Ok(meta) if is_link_like(&meta) || !meta.is_file() => {
                return Err(ThemeAssetCatalogError::UnsafePath)
            }
            Ok(_) => {}
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(ThemeAssetCatalogError::Io),
        }
        let temp = self.create_temp()?;
        write_new_synced(&temp.path, &bytes)?;
        #[cfg(test)]
        if self.fail_index_commit.swap(false, std::sync::atomic::Ordering::SeqCst) {
            return Err(ThemeAssetCatalogError::Io);
        }
        // `std::fs::rename` replaces an existing destination: POSIX rename(2) atomically on one
        // filesystem. On Windows std calls MoveFileExW with MOVEFILE_REPLACE_EXISTING, which
        // replaces a closed destination on one volume.
        // shortcut: Windows replace semantics are not verified by a run here, and this promises
        // atomic visibility, not durability; add a platform helper if Windows testing disproves it.
        std::fs::rename(&temp.path, &self.index_path).map_err(|_| ThemeAssetCatalogError::Io)
    }

    fn ensure_root(&self) -> Result<(), ThemeAssetCatalogError> {
        match std::fs::symlink_metadata(&self.root) {
            Ok(meta) => require_real_dir(&meta),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // shortcut: ancestors above the root may be links; only the root is policed.
                std::fs::create_dir_all(&self.root).map_err(|_| ThemeAssetCatalogError::Io)?;
                std::fs::symlink_metadata(&self.root)
                    .map_err(|_| ThemeAssetCatalogError::Io)
                    .and_then(|meta| require_real_dir(&meta))
            }
            Err(_) => Err(ThemeAssetCatalogError::Io),
        }
    }

    fn create_temp(&self) -> Result<TempIndex, ThemeAssetCatalogError> {
        for _ in 0..8 {
            let mut random = [0u8; 16];
            getrandom::fill(&mut random).map_err(|_| ThemeAssetCatalogError::Rng)?;
            let id: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
            let path = self.root.join(format!("{TEMP_PREFIX}{id}.tmp"));
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(_) => return Ok(TempIndex { path }),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(_) => return Err(ThemeAssetCatalogError::Io),
            }
        }
        Err(ThemeAssetCatalogError::Rng)
    }
}

/// Removes the temporary index file on every failure path.
struct TempIndex {
    path: PathBuf,
}

impl Drop for TempIndex {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Derive the entry and check the quotas a caller could exceed before any disk work.
fn entry_from(
    original_zip: &[u8],
    prepared: &PreparedThemeArchive,
) -> Result<CatalogEntry, ThemeAssetCatalogError> {
    let descriptor = &prepared.descriptor;
    if descriptor.schema != 1
        || descriptor.validator_version != VALIDATOR_VERSION
        || !descriptor.reference.valid()
        || !descriptor.package.valid()
        || descriptor.reference.id != descriptor.package.id
        || descriptor.reference.version != descriptor.package.version
        || hex64_of(&prepared.descriptor_bytes) != prepared.descriptor_digest
        || hex64_of(original_zip) != descriptor.reference.digest
    {
        return Err(ThemeAssetCatalogError::InvalidInput);
    }
    if original_zip.is_empty() || original_zip.len() > MAX_ARCHIVE_BYTES {
        return Err(ThemeAssetCatalogError::TooLarge);
    }
    if prepared.descriptor_bytes.len() > MAX_DESCRIPTOR_BYTES {
        return Err(ThemeAssetCatalogError::TooLarge);
    }
    if descriptor.assets.len() > MAX_ASSETS {
        return Err(ThemeAssetCatalogError::TooLarge);
    }
    let mut asset_bytes = 0u64;
    for row in &descriptor.assets {
        asset_bytes = asset_bytes
            .checked_add(u64::try_from(row.bytes).map_err(|_| ThemeAssetCatalogError::TooLarge)?)
            .ok_or(ThemeAssetCatalogError::TooLarge)?;
    }
    if asset_bytes > MAX_TOTAL_ASSET_BYTES {
        return Err(ThemeAssetCatalogError::TooLarge);
    }
    Ok(CatalogEntry {
        package: descriptor.package.clone(),
        reference: descriptor.reference.clone(),
        format: IndexFormat::Archive,
        raw_bytes: original_zip.len(),
        prepared: Some(CatalogPrepared {
            validator_version: descriptor.validator_version.to_string(),
            descriptor_digest: prepared.descriptor_digest.clone(),
            descriptor_bytes: prepared.descriptor_bytes.len(),
            asset_bytes: usize::try_from(asset_bytes).map_err(|_| ThemeAssetCatalogError::TooLarge)?,
        }),
    })
}

/// Self-consistency of one stored entry; the object layer proves the pair separately.
fn validate_entry(entry: &CatalogEntry) -> Result<(), ThemeAssetCatalogError> {
    if !entry.reference.valid()
        || !entry.package.valid()
        || entry.reference.id != entry.package.id
        || entry.reference.version != entry.package.version
    {
        return Err(ThemeAssetCatalogError::Corrupt);
    }
    if entry.raw_bytes == 0 || entry.raw_bytes > entry.format.raw_kind().max_bytes() {
        return Err(ThemeAssetCatalogError::Corrupt);
    }
    if let Some(prepared) = &entry.prepared {
        if entry.format != IndexFormat::Archive
            || entry.package.appearance.base != zdeck_schema::deck::Theme::Dark
            || !is_hex64(&prepared.descriptor_digest)
            || prepared.validator_version.is_empty()
            || prepared.validator_version.len() > MAX_VALIDATOR_VERSION_BYTES
            || !prepared.validator_version.bytes().all(|byte| byte.is_ascii_graphic())
            || prepared.descriptor_bytes == 0
            || prepared.descriptor_bytes > MAX_DESCRIPTOR_BYTES
            || prepared.asset_bytes as u64 > MAX_TOTAL_ASSET_BYTES
        {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
    }
    Ok(())
}

/// One catalog's aggregate budgets, counted per declaration with no sharing discount.
fn within_limits(entries: &[CatalogEntry]) -> Result<(), ThemeAssetCatalogError> {
    if entries.len() > MAX_CATALOG_ENTRIES {
        return Err(ThemeAssetCatalogError::TooLarge);
    }
    let (mut raw, mut prepared, mut descriptor) = (0u64, 0u64, 0u64);
    for entry in entries {
        raw = raw
            .checked_add(u64::try_from(entry.raw_bytes).map_err(|_| ThemeAssetCatalogError::TooLarge)?)
            .ok_or(ThemeAssetCatalogError::TooLarge)?;
        if let Some(row) = &entry.prepared {
            prepared = prepared
                .checked_add(u64::try_from(row.asset_bytes).map_err(|_| ThemeAssetCatalogError::TooLarge)?)
                .ok_or(ThemeAssetCatalogError::TooLarge)?;
            descriptor = descriptor
                .checked_add(u64::try_from(row.descriptor_bytes).map_err(|_| ThemeAssetCatalogError::TooLarge)?)
                .ok_or(ThemeAssetCatalogError::TooLarge)?;
        }
    }
    if raw > MAX_RAW_BYTES || prepared > MAX_PREPARED_BYTES || descriptor > MAX_DESCRIPTOR_CACHE_BYTES {
        return Err(ThemeAssetCatalogError::TooLarge);
    }
    Ok(())
}

/// Readback check of the descriptor fields the index entry promises. Bounded parse, strict nested
/// reference/package types, no asset decode and no raw fallback. Returns the normal asset count.
fn verify_descriptor(
    entry: &CatalogEntry,
    descriptor_bytes: &[u8],
) -> Result<usize, ThemeAssetCatalogError> {
    let prepared = entry.prepared.as_ref().ok_or(ThemeAssetCatalogError::Corrupt)?;
    let value: Value =
        serde_json::from_slice(descriptor_bytes).map_err(|_| ThemeAssetCatalogError::Corrupt)?;
    if value.get("schema").and_then(Value::as_u64) != Some(1)
        || value.get("validatorVersion").and_then(Value::as_str) != Some(prepared.validator_version.as_str())
    {
        return Err(ThemeAssetCatalogError::Corrupt);
    }
    let reference: CustomThemeReference =
        serde_json::from_value(value.get("reference").cloned().ok_or(ThemeAssetCatalogError::Corrupt)?)
            .map_err(|_| ThemeAssetCatalogError::Corrupt)?;
    let package: ThemePackage =
        serde_json::from_value(value.get("package").cloned().ok_or(ThemeAssetCatalogError::Corrupt)?)
            .map_err(|_| ThemeAssetCatalogError::Corrupt)?;
    if reference != entry.reference || package != entry.package {
        return Err(ThemeAssetCatalogError::Corrupt);
    }
    let rows = value.get("assets").and_then(Value::as_array).ok_or(ThemeAssetCatalogError::Corrupt)?;
    if rows.len() > MAX_ASSETS {
        return Err(ThemeAssetCatalogError::TooLarge);
    }
    let mut asset_bytes = 0u64;
    for row in rows {
        let bytes = row.get("bytes").and_then(Value::as_u64).ok_or(ThemeAssetCatalogError::Corrupt)?;
        if bytes == 0 {
            return Err(ThemeAssetCatalogError::Corrupt);
        }
        asset_bytes = asset_bytes.checked_add(bytes).ok_or(ThemeAssetCatalogError::TooLarge)?;
    }
    if asset_bytes != prepared.asset_bytes as u64 {
        return Err(ThemeAssetCatalogError::Corrupt);
    }
    Ok(rows.len())
}

fn is_hex64(value: &str) -> bool {
    value.len() == 64
        && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn hex64_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(windows)]
const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;

/// A link or any Windows reparse point (symlink, junction, mount point).
fn is_link_like(meta: &Metadata) -> bool {
    if meta.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

fn require_real_dir(meta: &Metadata) -> Result<(), ThemeAssetCatalogError> {
    if !meta.is_dir() || is_link_like(meta) {
        return Err(ThemeAssetCatalogError::UnsafePath);
    }
    Ok(())
}

fn write_new_synced(path: &Path, bytes: &[u8]) -> Result<(), ThemeAssetCatalogError> {
    let mut file = OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(path)
        .map_err(|_| ThemeAssetCatalogError::Io)?;
    file.write_all(bytes).map_err(|_| ThemeAssetCatalogError::Io)?;
    file.sync_all().map_err(|_| ThemeAssetCatalogError::Io)?;
    // Best effort, ignored like the rest of the house atomic-write path.
    if let Some(parent) = path.parent() {
        if let Ok(dir) = File::open(parent) {
            let _ = dir.sync_all();
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme_asset_prepare::{
        PreparedThemeAsset, PreparedThemeAssetDescriptor, PreparedThemeUrl,
    };
    use std::collections::HashMap;

    const ORIGINAL: &[u8] = include_bytes!("../tests/fixtures/theme-assets/minimal.zip");
    const OTHER: &[u8] = include_bytes!("../tests/fixtures/theme-assets/duplicate-assets.zip");

    fn stored_mime(kind: zdeck_plugin_host::theme_asset_archive::AssetKind) -> &'static str {
        use zdeck_plugin_host::theme_asset_archive::AssetKind;
        match kind {
            AssetKind::Ttf => "font/ttf",
            AssetKind::Otf => "font/otf",
            AssetKind::Png | AssetKind::Jpeg | AssetKind::Webp => "image/png",
        }
    }

    fn row_kind(kind: zdeck_plugin_host::theme_asset_archive::AssetKind) -> &'static str {
        use zdeck_plugin_host::theme_asset_archive::AssetKind;
        match kind {
            AssetKind::Ttf | AssetKind::Otf => "font",
            AssetKind::Png | AssetKind::Jpeg | AssetKind::Webp => "image",
        }
    }

    /// Test-only prepared result; the fixture asset is already a normalized 2x2 PNG and is never
    /// decoded through an in-process production path.
    fn prepared_from(original: &[u8]) -> PreparedThemeArchive {
        let inspected = inspect_asset_theme_archive(original).expect("fixture archive");
        let mut keys: HashMap<String, String> = HashMap::new();
        let mut rows = Vec::new();
        let mut assets = Vec::new();
        for (index, declared) in inspected.assets.iter().enumerate() {
            let key = format!("a{index}");
            let bytes = declared.bytes.clone();
            let mime = stored_mime(declared.kind);
            rows.push(PreparedThemeAssetDescriptor {
                key: key.clone(),
                kind: row_kind(declared.kind),
                mime,
                digest: hex64_of(&bytes),
                bytes: bytes.len(),
                width: Some(2),
                height: Some(2),
                license: declared.license.clone(),
            });
            assets.push(PreparedThemeAsset { key: key.clone(), bytes });
            keys.insert(declared.path.clone(), key);
        }
        let descriptor = crate::theme_asset_prepare::PreparedThemeDescriptor {
            schema: 1,
            reference: CustomThemeReference {
                id: inspected.package.id.clone(),
                version: inspected.package.version.clone(),
                digest: inspected.digest.clone(),
            },
            validator_version: VALIDATOR_VERSION,
            package: inspected.package,
            presentation: inspected.presentation,
            css: inspected.stylesheet.css,
            urls: inspected
                .stylesheet
                .urls
                .iter()
                .map(|url| PreparedThemeUrl {
                    placeholder: url.placeholder.clone(),
                    asset_key: keys.get(&url.path).expect("binding").clone(),
                })
                .collect(),
            assets: rows,
            license_text: inspected.license_text,
        };
        let descriptor_bytes = serde_json::to_vec(&descriptor).unwrap();
        let descriptor_digest = hex64_of(&descriptor_bytes);
        PreparedThemeArchive { descriptor, descriptor_bytes, descriptor_digest, assets }
    }

    struct TempRoot(PathBuf);

    impl TempRoot {
        fn new(name: &str) -> Self {
            let mut random = [0u8; 8];
            getrandom::fill(&mut random).unwrap();
            let id: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
            Self(std::env::temp_dir().join(format!("zdeck-asset-catalog-{name}-{id}")))
        }

        fn create(self) -> Self {
            std::fs::create_dir_all(&self.0).unwrap();
            self
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn reference_of(prepared: &PreparedThemeArchive) -> CustomThemeReference {
        prepared.descriptor.reference.clone()
    }

    #[test]
    fn constructor_creates_nothing() {
        let root = TempRoot::new("no-io");
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        assert!(!root.0.exists());
        assert_eq!(catalog.list().unwrap(), Vec::new());
        assert!(!root.0.exists());
    }

    #[test]
    fn installs_lists_and_reads_through_the_entry() {
        let root = TempRoot::new("roundtrip");
        let prepared = prepared_from(ORIGINAL);
        ThemeAssetCatalog::new(root.0.clone()).install(ORIGINAL, &prepared).unwrap();

        // A fresh instance sees the committed index, never an in-memory copy.
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let rows = catalog.list().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].availability, Availability::Ready);
        assert_eq!(rows[0].entry.reference, reference_of(&prepared));
        assert_eq!(rows[0].entry.raw_bytes, ORIGINAL.len());
        assert_eq!(rows[0].entry.format, IndexFormat::Archive);
        assert_eq!(
            rows[0].entry.prepared.as_ref().unwrap().validator_version,
            VALIDATOR_VERSION
        );
        let index = std::fs::read(root.0.join(INDEX_FILE_NAME)).unwrap();
        assert!(index.len() <= MAX_INDEX_BYTES);
        assert!(root.0.join(OBJECTS_DIR_NAME).join("raw").is_dir());

        let entry = catalog
            .resolve(&reference_of(&prepared), VALIDATOR_VERSION, &prepared.descriptor_digest)
            .unwrap();
        assert_eq!(catalog.read_descriptor(&entry).unwrap(), prepared.descriptor_bytes);
        assert_eq!(catalog.read_original(&entry).unwrap(), ORIGINAL);
        let asset_digest = prepared.descriptor.assets[0].digest.clone();
        let asset = catalog.read_asset(&entry, &asset_digest).unwrap();
        assert_eq!(asset.bytes, prepared.assets[0].bytes);
        assert_eq!(asset.mime, "image/png");
        // The digest is not a capability: an uncommitted digest and a stale hint are refused.
        assert_eq!(catalog.read_asset(&entry, &"0".repeat(64)), Err(ThemeAssetCatalogError::Unavailable));
        assert_eq!(
            catalog.resolve(&reference_of(&prepared), VALIDATOR_VERSION, &"1".repeat(64)),
            Err(ThemeAssetCatalogError::Unavailable)
        );
        assert_eq!(
            catalog.resolve(&reference_of(&prepared), "theme-assets-0", &prepared.descriptor_digest),
            Err(ThemeAssetCatalogError::Stale)
        );
    }

    #[test]
    fn exact_duplicate_is_idempotent_and_other_digest_conflicts() {
        let root = TempRoot::new("duplicate");
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let prepared = prepared_from(ORIGINAL);
        let first = catalog.install(ORIGINAL, &prepared).unwrap();
        assert_eq!(catalog.install(ORIGINAL, &prepared), Ok(first));
        assert_eq!(catalog.list().unwrap().len(), 1);

        // Same package id+version, different original bytes.
        let other = prepared_from(OTHER);
        assert_eq!(other.descriptor.package, prepared.descriptor.package);
        assert_eq!(catalog.install(OTHER, &other), Err(ThemeAssetCatalogError::Conflict));
        assert_eq!(catalog.list().unwrap().len(), 1);
    }

    #[test]
    fn corrupt_index_is_visible_and_never_overwritten() {
        let root = TempRoot::new("corrupt").create();
        let path = root.0.join(INDEX_FILE_NAME);
        std::fs::write(&path, b"{\"schema\":2,\"themes\":[}").unwrap();
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let prepared = prepared_from(ORIGINAL);
        assert_eq!(catalog.list(), Err(ThemeAssetCatalogError::Corrupt));
        assert_eq!(catalog.install(ORIGINAL, &prepared), Err(ThemeAssetCatalogError::Corrupt));
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"schema\":2,\"themes\":[}");
    }

    #[test]
    fn rejects_unknown_and_duplicate_index_keys() {
        let root = TempRoot::new("keys").create();
        let prepared = prepared_from(ORIGINAL);
        let entry = entry_from(ORIGINAL, &prepared).unwrap();
        let entry_json = serde_json::to_string(&entry).unwrap();
        let valid = format!("{{\"schema\":2,\"themes\":[{entry_json}]}}");
        let path = root.0.join(INDEX_FILE_NAME);
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        std::fs::write(&path, &valid).unwrap();
        assert_eq!(catalog.list().unwrap().len(), 1);

        for rejected in [
            valid.replace("\"schema\":2", "\"schema\":2,\"extra\":1"),
            valid.replace("\"rawBytes\":", "\"rawBytes\":1,\"rawBytes\":"),
            valid.replace("\"descriptorDigest\":\"", "\"descriptorDigest\":\"0\",\"descriptorDigest\":\""),
            valid.replace("\"schema\":2", "\"schema\":1"),
        ] {
            std::fs::write(&path, rejected.as_bytes()).unwrap();
            assert_eq!(catalog.list(), Err(ThemeAssetCatalogError::Corrupt), "accepted {rejected}");
            assert_eq!(std::fs::read(&path).unwrap(), rejected.as_bytes());
        }
    }

    #[test]
    fn enforces_count_and_byte_quotas_before_disk() {
        let prepared = prepared_from(ORIGINAL);
        let base = entry_from(ORIGINAL, &prepared).unwrap();

        assert!(within_limits(&vec![base.clone(); MAX_CATALOG_ENTRIES]).is_ok());
        assert_eq!(
            within_limits(&vec![base.clone(); MAX_CATALOG_ENTRIES + 1]),
            Err(ThemeAssetCatalogError::TooLarge)
        );

        // 5 x 16 MiB originals exceed the 64 MiB aggregate raw budget.
        let mut wide = base.clone();
        wide.raw_bytes = MAX_ARCHIVE_BYTES;
        assert_eq!(within_limits(&vec![wide; 5]), Err(ThemeAssetCatalogError::TooLarge));

        // 5 x 32 MiB prepared declarations exceed the 128 MiB aggregate prepared budget.
        let mut heavy = base;
        heavy.prepared.as_mut().unwrap().asset_bytes = MAX_TOTAL_ASSET_BYTES as usize;
        assert_eq!(within_limits(&vec![heavy; 5]), Err(ThemeAssetCatalogError::TooLarge));

        // An over-budget declaration is refused before anything is written to disk.
        let root = TempRoot::new("quota-install").create();
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let mut oversized = prepared_from(ORIGINAL);
        oversized.descriptor.assets[0].bytes = MAX_TOTAL_ASSET_BYTES as usize + 1;
        oversized.descriptor_bytes = serde_json::to_vec(&oversized.descriptor).unwrap();
        oversized.descriptor_digest = hex64_of(&oversized.descriptor_bytes);
        assert_eq!(catalog.install(ORIGINAL, &oversized), Err(ThemeAssetCatalogError::TooLarge));
        assert!(!root.0.join(OBJECTS_DIR_NAME).exists());
        assert!(!root.0.join(INDEX_FILE_NAME).exists());
    }

    #[test]
    fn missing_objects_and_stale_versions_are_unavailable_rows() {
        let root = TempRoot::new("unavailable");
        let prepared = prepared_from(ORIGINAL);
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let entry = catalog.install(ORIGINAL, &prepared).unwrap();

        let raw = root
            .0
            .join(OBJECTS_DIR_NAME)
            .join("raw")
            .join(format!("{}.zip", entry.reference.digest));
        std::fs::remove_file(&raw).unwrap();
        let rows = catalog.list().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].availability, Availability::Unavailable(ThemeAssetCatalogError::Unavailable));
        assert_eq!(rows[0].entry.reference, entry.reference);
        assert_eq!(catalog.read_original(&entry), Err(ThemeAssetCatalogError::Unavailable));

        // Reinstall repairs the missing object from the verified stage, keeping the reference.
        assert_eq!(catalog.install(ORIGINAL, &prepared), Ok(entry.clone()));
        assert_eq!(catalog.list().unwrap()[0].availability, Availability::Ready);

        // A validator bump marks the entry stale; no older generation is served.
        let path = root.0.join(INDEX_FILE_NAME);
        let mut index: CatalogIndex = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        index.themes[0].prepared.as_mut().unwrap().validator_version = "theme-assets-0".into();
        std::fs::write(&path, serde_json::to_vec(&index).unwrap()).unwrap();
        let rows = catalog.list().unwrap();
        assert_eq!(rows[0].availability, Availability::Unavailable(ThemeAssetCatalogError::Stale));
        assert_eq!(catalog.read_descriptor(&entry), Err(ThemeAssetCatalogError::Stale));
        // Explicit re-preparation upgrades the cache generation without changing ZIP identity.
        let repaired = catalog.install(ORIGINAL, &prepared).unwrap();
        assert_eq!(repaired.reference, entry.reference);
        assert_eq!(catalog.list().unwrap()[0].availability, Availability::Ready);
    }

    #[test]
    fn missing_prepared_asset_is_unavailable_and_corruption_does_not_rewrite_index() {
        let root = TempRoot::new("missing-asset");
        let prepared = prepared_from(ORIGINAL);
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let entry = catalog.install(ORIGINAL, &prepared).unwrap();
        let descriptor_digest = prepared.descriptor_digest.clone();
        let path = root.0.join(OBJECTS_DIR_NAME).join("prepared").join(&entry.reference.digest)
            .join(format!("{VALIDATOR_VERSION}.{descriptor_digest}"))
            .join(&prepared.descriptor.assets[0].digest);
        std::fs::remove_file(&path).unwrap();
        assert_eq!(catalog.list().unwrap()[0].availability, Availability::Unavailable(ThemeAssetCatalogError::Unavailable));
        // A damaged existing generation stays visible; automatic generation repair is deferred.
        assert!(catalog.install(ORIGINAL, &prepared).is_err());
        let before = std::fs::read(root.0.join(INDEX_FILE_NAME)).unwrap();
        std::fs::write(&path, b"corrupt").unwrap();
        assert_eq!(catalog.install(ORIGINAL, &prepared), Err(ThemeAssetCatalogError::Corrupt));
        assert_eq!(std::fs::read(root.0.join(INDEX_FILE_NAME)).unwrap(), before);
        assert_eq!(std::fs::read(path).unwrap(), b"corrupt");
        catalog.remove(&entry.reference, &[]).unwrap();
        assert_eq!(catalog.read_original(&entry), Err(ThemeAssetCatalogError::Unavailable));
        assert_eq!(catalog.read_descriptor(&entry), Err(ThemeAssetCatalogError::Unavailable));
    }

    #[test]
    fn failed_index_commit_keeps_the_previous_index() {
        let root = TempRoot::new("commit-failure");
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let prepared = prepared_from(ORIGINAL);
        catalog.install(ORIGINAL, &prepared).unwrap();
        let path = root.0.join(INDEX_FILE_NAME);

        // Free the id+version first so the second install reaches the index commit.
        catalog.remove(&prepared.descriptor.reference, &[]).unwrap();
        let before = std::fs::read(&path).unwrap();
        let other = prepared_from(OTHER);
        catalog.fail_next_index_commit();
        assert_eq!(catalog.install(OTHER, &other), Err(ThemeAssetCatalogError::Io));
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(catalog.list().unwrap(), Vec::new());
        // The same install succeeds once the injection is consumed.
        catalog.install(OTHER, &other).unwrap();
        assert_eq!(catalog.list().unwrap().len(), 1);
        // No temporary file is left behind.
        let leftovers: Vec<_> = std::fs::read_dir(&root.0)
            .unwrap()
            .filter_map(|entry| entry.ok())
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(TEMP_PREFIX))
            .collect();
        assert_eq!(leftovers, Vec::<String>::new());
    }

    #[test]
    fn remove_blocks_in_use_and_stale_and_is_idempotent() {
        let root = TempRoot::new("remove");
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let prepared = prepared_from(ORIGINAL);
        let entry = catalog.install(ORIGINAL, &prepared).unwrap();
        let reference = entry.reference.clone();

        assert_eq!(catalog.remove(&reference, std::slice::from_ref(&reference)), Err(ThemeAssetCatalogError::InUse));
        // Both package and reference bytes survive an in-use refusal.
        assert_eq!(std::fs::read(root.0.join(OBJECTS_DIR_NAME).join("raw").join(format!("{}.zip", reference.digest))).unwrap(), ORIGINAL);

        assert_eq!(catalog.remove(&reference, &[]), Ok(true));
        assert_eq!(catalog.list().unwrap(), Vec::new());
        // Objects are retained for a future GC stage, not deleted with the index entry.
        assert!(root.0.join(OBJECTS_DIR_NAME).join("raw").join(format!("{}.zip", reference.digest)).is_file());
        assert_eq!(catalog.remove(&reference, &[]), Ok(false));

        let mut stale = reference.clone();
        stale.digest = "0".repeat(64);
        assert_eq!(catalog.remove(&stale, &[]), Ok(false));

        let entry = catalog.install(ORIGINAL, &prepared).unwrap();
        let mut other_digest = entry.reference.clone();
        other_digest.digest = "1".repeat(64);
        assert_eq!(catalog.remove(&other_digest, &[]), Err(ThemeAssetCatalogError::Stale));
        // An in-use id+version blocks removal even with a mismatched digest.
        assert_eq!(catalog.remove(&other_digest, std::slice::from_ref(&entry.reference)), Err(ThemeAssetCatalogError::InUse));
    }

    // Windows junctions/reparse points use the same metadata path but are not exercised by a run
    // here; this test covers the Unix symlink case only.
    #[cfg(unix)]
    #[test]
    fn refuses_symlinked_root_and_index() {
        let root = TempRoot::new("symlink").create();
        let real = root.0.join("real");
        std::fs::create_dir(&real).unwrap();
        let link = root.0.join("link");
        std::os::unix::fs::symlink(&real, &link).unwrap();

        let catalog = ThemeAssetCatalog::new(link);
        let prepared = prepared_from(ORIGINAL);
        assert_eq!(catalog.list(), Err(ThemeAssetCatalogError::UnsafePath));
        assert_eq!(catalog.install(ORIGINAL, &prepared), Err(ThemeAssetCatalogError::UnsafePath));

        // A symlinked index file is refused even below a real root, and the target is untouched.
        let empty = b"{\"schema\":2,\"themes\":[]}";
        let target = root.0.join("target.json");
        std::fs::write(&target, empty).unwrap();
        let index = real.join(INDEX_FILE_NAME);
        std::os::unix::fs::symlink(&target, &index).unwrap();
        let real_catalog = ThemeAssetCatalog::new(real.clone());
        assert_eq!(real_catalog.list(), Err(ThemeAssetCatalogError::UnsafePath));
        assert_eq!(real_catalog.install(ORIGINAL, &prepared), Err(ThemeAssetCatalogError::UnsafePath));
        assert_eq!(std::fs::read(&target).unwrap(), empty);
    }

    fn json_row(package: &ThemePackage, raw: &[u8]) -> CatalogImport {
        CatalogImport {
            kind: RawKind::Json,
            raw: raw.to_vec(),
            package: package.clone(),
            reference: CustomThemeReference {
                id: package.id.clone(),
                version: package.version.clone(),
                digest: hex64_of(raw),
            },
        }
    }

    #[test]
    fn imports_mixed_json_and_archive_rows_without_prepared_generation() {
        let root = TempRoot::new("mixed").create();
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let prepared = prepared_from(ORIGINAL);
        let archive = catalog.install(ORIGINAL, &prepared).unwrap();
        let mut package = prepared.descriptor.package.clone();
        package.id = "maze-json".into();
        let raw = serde_json::to_vec(&package).unwrap();
        let reference = CustomThemeReference {
            id: package.id.clone(),
            version: package.version.clone(),
            digest: hex64_of(&raw),
        };
        let json = catalog.import_raw(RawKind::Json, &raw, package.clone(), reference.clone()).unwrap().0;
        assert_eq!(json.format, IndexFormat::Json);
        assert_eq!(json.raw_bytes, raw.len());
        assert_eq!(json.prepared, None);

        let index: Value = serde_json::from_slice(&std::fs::read(root.0.join(INDEX_FILE_NAME)).unwrap()).unwrap();
        assert_eq!(index["schema"], 2);
        assert_eq!(index["themes"].as_array().unwrap().len(), 2);
        let rows = index["themes"].as_array().unwrap();
        let json_row = rows.iter().find(|row| row["format"] == "json").unwrap();
        assert!(json_row["prepared"].is_null());
        assert_eq!(json_row["rawBytes"], raw.len());
        assert!(root.0.join(OBJECTS_DIR_NAME).join("raw").join(format!("{}.json", reference.digest)).is_file());
        assert!(root.0.join(OBJECTS_DIR_NAME).join("raw").join(format!("{}.zip", archive.reference.digest)).is_file());
        assert_eq!(catalog.read_entry_raw(&json).unwrap(), raw);

        // Exact duplicate is idempotent; a different digest for the id+version conflicts.
        let before = std::fs::read(root.0.join(INDEX_FILE_NAME)).unwrap();
        assert_eq!(
            catalog.import_raw(RawKind::Json, &raw, package.clone(), reference.clone()),
            Ok((json.clone(), false))
        );
        assert_eq!(std::fs::read(root.0.join(INDEX_FILE_NAME)).unwrap(), before);
        let mut changed = package;
        changed.name.push_str(" changed");
        let changed_raw = serde_json::to_vec(&changed).unwrap();
        assert_eq!(
            catalog.import_raw(RawKind::Json, &changed_raw, changed, CustomThemeReference {
                id: reference.id.clone(),
                version: reference.version.clone(),
                digest: hex64_of(&changed_raw),
            }),
            Err(ThemeAssetCatalogError::Conflict)
        );
        assert_eq!(std::fs::read(root.0.join(INDEX_FILE_NAME)).unwrap(), before);
    }

    #[test]
    fn migration_commits_once_and_never_merges_into_an_existing_index() {
        let root = TempRoot::new("migration").create();
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        let prepared = prepared_from(ORIGINAL);
        let mut package = prepared.descriptor.package.clone();
        package.id = "maze-json".into();
        let json_raw = serde_json::to_vec(&package).unwrap();
        let imports = vec![
            json_row(&package, &json_raw),
            CatalogImport {
                kind: RawKind::Zip,
                raw: ORIGINAL.to_vec(),
                package: prepared.descriptor.package.clone(),
                reference: prepared.descriptor.reference.clone(),
            },
        ];
        assert!(!catalog.has_index().unwrap());
        assert_eq!(catalog.commit_migrated(&imports), Ok(true));
        assert!(catalog.has_index().unwrap());
        let entries = catalog.entries().unwrap();
        assert_eq!(entries.len(), 2);
        for (entry, import) in entries.iter().zip(&imports) {
            assert_eq!(entry.prepared, None);
            assert_eq!(catalog.read_entry_raw(entry).unwrap(), import.raw);
        }
        let index = std::fs::read(root.0.join(INDEX_FILE_NAME)).unwrap();
        // A second migration pass is a no-op and never merges older input.
        assert_eq!(catalog.commit_migrated(&imports), Ok(false));
        assert_eq!(std::fs::read(root.0.join(INDEX_FILE_NAME)).unwrap(), index);
    }

    #[test]
    fn leaves_the_legacy_schema_one_catalog_untouched() {
        let root = TempRoot::new("legacy").create();
        let legacy = root.0.join("themes.v1.json");
        let legacy_bytes = b"{ \"schema\" : 1, \"themes\" : [] }\n";
        std::fs::write(&legacy, legacy_bytes).unwrap();
        let prepared = prepared_from(ORIGINAL);
        let catalog = ThemeAssetCatalog::new(root.0.clone());
        catalog.install(ORIGINAL, &prepared).unwrap();
        catalog.remove(&reference_of(&prepared), &[]).unwrap();
        assert_eq!(std::fs::read(&legacy).unwrap(), legacy_bytes);
        assert!(root.0.join(INDEX_FILE_NAME).is_file());
    }
}
