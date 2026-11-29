//! Native persistent catalog for validated external theme packages.
//!
//! One authoritative index lives below the host's app-data root. Raw package bytes are retained
//! as exact digest-addressed objects: JSON source text for schema-1 packages and the exact ZIP for
//! schema-2 archives. The index (`themes.v2.json`, schema 2) stores only derived metadata; a row's
//! `package` is revalidated against its raw object on every read.
//!
//! Guarantees:
//! * construction performs no I/O, so a settings problem never blocks launch;
//! * the schema-1 `themes.v1.json` file is a read-only migration input, preserved byte-exact and
//!   never written again; when the v2 index exists it is alone authoritative, and a corrupt v2
//!   never falls back to v1;
//! * reads are bounded before bytes are read, and only regular files are accepted;
//! * every mutation publishes and read-back-verifies its raw object first, then commits the index
//!   atomically last; a failed commit leaves the previous index healthy;
//! * installing an exact duplicate is idempotent and does not rewrite the index; a different
//!   digest for the same id and version is a visible conflict across both formats;
//! * all filesystem work runs on `spawn_blocking`; the index engine owns the single mutation lock.

use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::watch;
use zdeck_plugin_host::theme_archive::{
    inspect_style_theme_source, MAX_ARCHIVE_SOURCE_BYTES, SOURCE_PREFIX,
};
use zdeck_schema::theme_package::{
    parse_theme_package, CustomThemeReference, ThemePackage, MAX_THEME_PACKAGE_BYTES,
};

use crate::theme_asset_catalog::{
    Availability, CatalogEntry, CatalogImport, CatalogSummary, IndexFormat, ThemeAssetCatalog,
    ThemeAssetCatalogError,
};
use crate::theme_asset_prepare::PreparedThemeArchive;
use crate::theme_asset_store::RawKind;

/// Read-only schema-1 input; never written after the first migration.
const LEGACY_CATALOG_FILE_NAME: &str = "themes.v1.json";
/// Whole legacy catalog budget, checked before reading. Only the migration reads it.
const MAX_LEGACY_CATALOG_BYTES: u64 = 256 * 1024;
const MAX_LEGACY_ENTRIES: usize = 16;
const MAX_SUMMARY_BYTES: usize = 128 * 1024;
const MAX_DESCRIPTOR_BYTES: usize = 768 * 1024;
const MAX_RESOURCE_BYTES: usize = 32 * 1024 * 1024;
const JSON_INVALID: &str = "This file is not a valid theme package. Use a bounded schema 1 zdeck-theme JSON file or a supported Terminal theme archive.";

/// One installed package plus its exact source and derived reference.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTheme {
    pub package: ThemePackage,
    pub reference: CustomThemeReference,
    /// Exact original package bytes: JSON text, or canonical `zdeck-archive:` base64.
    pub source: String,
}

/// Exact descriptor hint for a ready archive. A digest is not a capability on its own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeDescriptorHint {
    pub validator_version: String,
    pub descriptor_digest: String,
    pub descriptor_bytes: usize,
}

/// One bounded installed-theme row. No raw ZIP or per-asset payload appears here.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeSummary {
    pub package: ThemePackage,
    pub reference: CustomThemeReference,
    pub format: IndexFormat,
    pub availability: ThemeAvailability,
    pub error: Option<String>,
    pub descriptor_hint: Option<ThemeDescriptorHint>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum ThemeAvailability {
    Ready,
    Unavailable,
}

/// New list contract. `error` stays null; a corrupt index returns the typed error instead.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThemeCatalogSummary {
    pub themes: Vec<ThemeSummary>,
    pub error: Option<String>,
}

/// Sanitized, typed errors for the future IPC layer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ThemeStoreError {
    InvalidPackage { message: String },
    LimitReached { message: String },
    InvalidCatalog { message: String },
    Conflict { message: String },
    InUse { message: String },
    NotFound { message: String },
    Forbidden { message: String },
    Unavailable { message: String },
    Io { message: String },
}

impl ThemeStoreError {
    pub(crate) fn invalid_package(message: impl Into<String>) -> Self {
        Self::InvalidPackage { message: message.into() }
    }
    pub(crate) fn limit(message: impl Into<String>) -> Self {
        Self::LimitReached { message: message.into() }
    }
    pub(crate) fn invalid_catalog(message: impl Into<String>) -> Self {
        Self::InvalidCatalog { message: message.into() }
    }
    pub(crate) fn conflict(message: impl Into<String>) -> Self {
        Self::Conflict { message: message.into() }
    }
    pub(crate) fn in_use(message: impl Into<String>) -> Self {
        Self::InUse { message: message.into() }
    }
    pub(crate) fn not_found(message: impl Into<String>) -> Self {
        Self::NotFound { message: message.into() }
    }
    pub(crate) fn io(message: impl Into<String>) -> Self {
        Self::Io { message: message.into() }
    }
    pub fn forbidden(message: impl Into<String>) -> Self {
        Self::Forbidden { message: message.into() }
    }
    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::Unavailable { message: message.into() }
    }

    /// Stable sanitized text for a summary row. Never a path or decoder diagnostic.
    pub fn message(&self) -> &'static str {
        match self {
            Self::InvalidPackage { .. } => "The theme package is not valid.",
            Self::LimitReached { .. } => "The theme catalog exceeds its size limit.",
            Self::InvalidCatalog { .. } => "A stored theme catalog entry does not verify.",
            Self::Conflict { .. } => "Another theme with this id and version is already installed.",
            Self::InUse { .. } => "This theme is still used by a saved deck.",
            Self::NotFound { .. } => "That theme version is not installed.",
            Self::Forbidden { .. } => "This theme action is only available in the local desktop editor.",
            Self::Unavailable { .. } => "The theme catalog is unavailable.",
            Self::Io { .. } => "The theme catalog storage failed.",
        }
    }
}

impl From<ThemeAssetCatalogError> for ThemeStoreError {
    fn from(error: ThemeAssetCatalogError) -> Self {
        match error {
            ThemeAssetCatalogError::TooLarge => Self::limit(error.message()),
            ThemeAssetCatalogError::Conflict => Self::conflict(error.message()),
            ThemeAssetCatalogError::InUse => Self::in_use(error.message()),
            ThemeAssetCatalogError::Io | ThemeAssetCatalogError::Rng => Self::io(error.message()),
            ThemeAssetCatalogError::Locked => Self::unavailable(error.message()),
            ThemeAssetCatalogError::InvalidInput
            | ThemeAssetCatalogError::Unavailable
            | ThemeAssetCatalogError::Corrupt
            | ThemeAssetCatalogError::Stale
            | ThemeAssetCatalogError::UnsafePath => Self::invalid_catalog(error.message()),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyCatalog {
    schema: u32,
    themes: Vec<LegacyTheme>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyTheme {
    /// Exact package source text as stored by schema 1.
    source: String,
}

/// Authoritative theme catalog: one index engine plus its exact raw objects.
///
/// Construction performs no I/O, so a settings problem never blocks launch.
pub struct ThemeStore {
    root: PathBuf,
    engine: Arc<ThemeAssetCatalog>,
    /// Wakes the phone service after a successful commit. No I/O here.
    changed: watch::Sender<()>,
}

impl ThemeStore {
    /// `root` is the native-owned app-data directory. Construction creates nothing.
    pub fn new(root: PathBuf) -> Self {
        Self {
            engine: Arc::new(ThemeAssetCatalog::new(root.clone())),
            root,
            changed: watch::channel(()).0,
        }
    }

    /// Subscribe to successful catalog changes. This is a wake-up hint only;
    /// readers still load the authoritative catalog from the store.
    pub fn subscribe(&self) -> watch::Receiver<()> {
        self.changed.subscribe()
    }

    /// Read and validate the persisted catalog, preserving its order. A non-empty schema-1 file
    /// is migrated on this first read; an empty catalog writes no index.
    pub async fn list(&self) -> Result<Vec<InstalledTheme>, ThemeStoreError> {
        self.migrate().await?;
        let engine = self.engine.clone();
        blocking(move || list_blocking(&engine)).await
    }

    /// Validate and append a package. Exact duplicates succeed without writing.
    pub async fn install(&self, bytes: &[u8]) -> Result<InstalledTheme, ThemeStoreError> {
        if bytes.len() > MAX_ARCHIVE_SOURCE_BYTES {
            return Err(ThemeStoreError::invalid_package("This theme source exceeds its bounded size limit."));
        }
        self.migrate().await?;
        let engine = self.engine.clone();
        let changed = self.changed.clone();
        let bytes = bytes.to_vec();
        blocking(move || {
            let (installed, committed) = install_blocking(&engine, &bytes)?;
            // Blocking work can outlive a cancelled caller; its commit must still notify phones.
            if committed { let _ = changed.send(()); }
            Ok(installed)
        }).await
    }

    /// Register one already-prepared schema-3 archive after an explicit review install.
    ///
    /// The caller has bounded and captured the exact reviewed bytes; this only re-checks that the
    /// original digest still matches the prepared reference, then delegates to the catalog engine
    /// under its mutation lock and wakes catalog watchers after a commit. No raw source is
    /// returned. Shared `Arc`s avoid copying the up-to-32 MiB prepared payload.
    pub(crate) async fn install_prepared(
        &self,
        raw: Arc<Vec<u8>>,
        prepared: Arc<PreparedThemeArchive>,
    ) -> Result<CatalogEntry, ThemeStoreError> {
        if raw.is_empty()
            || raw.len() > crate::theme_asset_prepare::MAX_ARCHIVE_BYTES
            || digest(&raw) != prepared.descriptor.reference.digest
        {
            return Err(ThemeStoreError::invalid_package("The reviewed theme archive does not match its reference."));
        }
        self.migrate().await?;
        let engine = self.engine.clone();
        let changed = self.changed.clone();
        blocking(move || {
            let entry = engine.install(&raw, &prepared)?;
            let _ = changed.send(());
            Ok(entry)
        })
        .await
    }

    /// Bounded list metadata for the future frontend DTO transition. The legacy
    /// `list` wire shape stays unchanged in this batch.
    pub async fn catalog_summary(&self) -> Result<ThemeCatalogSummary, ThemeStoreError> {
        self.migrate().await?;
        let engine = self.engine.clone();
        blocking(move || summary_blocking(&engine)).await
    }

    /// Exact legacy wire row for one committed reference that has no prepared generation.
    ///
    /// This is the only bridge from the schema-2/3 catalog to the unchanged legacy wire shape;
    /// a prepared row is refused before any raw object is read, so no schema-3 archive is ever
    /// re-encoded as base64 source. Lookup is by the full reference, never id/version alone.
    pub async fn read_legacy_source(
        &self,
        reference: &CustomThemeReference,
    ) -> Result<InstalledTheme, ThemeStoreError> {
        if !reference.valid() {
            return Err(ThemeStoreError::invalid_package("The theme reference is invalid."));
        }
        self.migrate().await?;
        let engine = self.engine.clone();
        let reference = reference.clone();
        blocking(move || read_legacy_source_blocking(&engine, &reference)).await
    }

    /// Exact descriptor for one committed reference and currently valid hint.
    pub async fn resource_descriptor(
        &self,
        reference: &CustomThemeReference,
        validator_version: &str,
        descriptor_digest: &str,
    ) -> Result<Vec<u8>, ThemeStoreError> {
        validate_resource_hint(reference, validator_version, descriptor_digest)?;
        self.migrate().await?;
        let engine = self.engine.clone();
        let reference = reference.clone();
        let validator_version = validator_version.to_owned();
        let descriptor_digest = descriptor_digest.to_owned();
        blocking(move || {
            let entry = engine.resolve(&reference, &validator_version, &descriptor_digest)?;
            let bytes = engine.read_descriptor(&entry)?;
            if bytes.is_empty() || bytes.len() > MAX_DESCRIPTOR_BYTES {
                return Err(ThemeStoreError::invalid_catalog("The theme descriptor does not verify."));
            }
            Ok(bytes)
        })
        .await
    }

    /// One normalized asset addressed by a host-assigned key, never by a path or digest alone.
    pub async fn resource_asset(
        &self,
        reference: &CustomThemeReference,
        validator_version: &str,
        descriptor_digest: &str,
        asset_key: &str,
    ) -> Result<Vec<u8>, ThemeStoreError> {
        validate_resource_hint(reference, validator_version, descriptor_digest)?;
        if !valid_asset_key(asset_key) {
            return Err(ThemeStoreError::invalid_package("The theme resource key is invalid."));
        }
        self.migrate().await?;
        let engine = self.engine.clone();
        let reference = reference.clone();
        let validator_version = validator_version.to_owned();
        let descriptor_digest = descriptor_digest.to_owned();
        let asset_key = asset_key.to_owned();
        blocking(move || {
            let entry = engine.resolve(&reference, &validator_version, &descriptor_digest)?;
            let descriptor = engine.read_descriptor(&entry)?;
            let (asset_digest, expected_bytes, expected_mime) = descriptor_asset_row(&descriptor, &asset_key)?;
            let asset = engine.read_asset(&entry, &asset_digest)?;
            if asset.bytes.is_empty() || asset.bytes.len() != expected_bytes || asset.mime != expected_mime {
                return Err(ThemeStoreError::invalid_catalog("The theme resource does not verify."));
            }
            Ok(asset.bytes)
        })
        .await
    }

    /// Remove an exact installed reference. In-use references (including trash)
    /// are refused; the caller supplies only trusted references.
    pub async fn remove(
        &self,
        reference: &CustomThemeReference,
        in_use: &[CustomThemeReference],
    ) -> Result<(), ThemeStoreError> {
        if !reference.valid() {
            return Err(ThemeStoreError::invalid_package("The theme reference is invalid."));
        }
        self.migrate().await?;
        let engine = self.engine.clone();
        let reference = reference.clone();
        let in_use = in_use.to_vec();
        let changed = self.changed.clone();
        blocking(move || {
            remove_blocking(&engine, &reference, &in_use)?;
            let _ = changed.send(());
            Ok(())
        }).await
    }

    /// One bounded migration attempt, if the v2 index does not exist yet.
    async fn migrate(&self) -> Result<(), ThemeStoreError> {
        let root = self.root.clone();
        let engine = self.engine.clone();
        let changed = self.changed.clone();
        blocking(move || {
            if migrate_if_needed(&root, &engine)? { let _ = changed.send(()); }
            Ok(())
        }).await
    }
}

async fn blocking<T, F>(work: F) -> Result<T, ThemeStoreError>
where
    F: FnOnce() -> Result<T, ThemeStoreError> + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|_| ThemeStoreError::io("The theme catalog task did not complete."))?
}

fn summary_blocking(engine: &ThemeAssetCatalog) -> Result<ThemeCatalogSummary, ThemeStoreError> {
    let rows: Vec<CatalogSummary> = engine.list()?;
    let mut themes = Vec::with_capacity(rows.len());
    for row in rows {
        let (availability, error) = match row.availability {
            Availability::Ready if row.entry.prepared.is_none() => {
                // Prepared-none rows have no cache to inspect; reparse their raw bytes now.
                match installed_from_entry(engine, &row.entry) {
                    Ok(_) => (ThemeAvailability::Ready, None),
                    Err(error) => (ThemeAvailability::Unavailable, Some(error.message().to_owned())),
                }
            }
            Availability::Ready => (ThemeAvailability::Ready, None),
            Availability::Unavailable(error) => {
                (ThemeAvailability::Unavailable, Some(error.message().to_owned()))
            }
        };
        let descriptor_hint = if availability == ThemeAvailability::Ready {
            row.entry.prepared.as_ref().map(|prepared| ThemeDescriptorHint {
                validator_version: prepared.validator_version.clone(),
                descriptor_digest: prepared.descriptor_digest.clone(),
                descriptor_bytes: prepared.descriptor_bytes,
            })
        } else {
            None
        };
        themes.push(ThemeSummary {
            package: row.entry.package,
            reference: row.entry.reference,
            format: row.entry.format,
            availability,
            error,
            descriptor_hint,
        });
    }
    let summary = ThemeCatalogSummary { themes, error: None };
    let bytes = serde_json::to_vec(&summary)
        .map_err(|_| ThemeStoreError::invalid_catalog("The theme summary could not be serialized."))?;
    if bytes.len() > MAX_SUMMARY_BYTES {
        return Err(ThemeStoreError::limit("The theme summary exceeds its size limit."));
    }
    Ok(summary)
}

fn validate_resource_hint(
    reference: &CustomThemeReference,
    validator_version: &str,
    descriptor_digest: &str,
) -> Result<(), ThemeStoreError> {
    if !reference.valid()
        || !is_hex64(descriptor_digest)
        || validator_version.is_empty()
        || validator_version.len() > 32
        || !validator_version.bytes().all(|byte| byte.is_ascii_graphic())
    {
        return Err(ThemeStoreError::invalid_package("The theme resource hint is invalid."));
    }
    Ok(())
}

fn valid_asset_key(key: &str) -> bool {
    let Some(number) = key.strip_prefix('a') else { return false };
    if number.is_empty() || number.len() > 2 || (number.len() > 1 && number.starts_with('0')) {
        return false;
    }
    number.bytes().all(|byte| byte.is_ascii_digit())
        && number.parse::<u8>().is_ok_and(|index| index < 16)
}

fn descriptor_asset_row(
    descriptor: &[u8],
    asset_key: &str,
) -> Result<(String, usize, String), ThemeStoreError> {
    let value: serde_json::Value = serde_json::from_slice(descriptor)
        .map_err(|_| ThemeStoreError::invalid_catalog("The theme descriptor does not verify."))?;
    let rows = value
        .get("assets")
        .and_then(serde_json::Value::as_array)
        .ok_or_else(|| ThemeStoreError::invalid_catalog("The theme descriptor does not verify."))?;
    let mut found = None;
    for row in rows {
        if row.get("key").and_then(serde_json::Value::as_str) != Some(asset_key) {
            continue;
        }
        if found.is_some() {
            return Err(ThemeStoreError::invalid_catalog("The theme descriptor does not verify."));
        }
        let digest = row
            .get("digest")
            .and_then(serde_json::Value::as_str)
            .filter(|digest| is_hex64(digest))
            .ok_or_else(|| ThemeStoreError::invalid_catalog("The theme descriptor does not verify."))?;
        let bytes = row
            .get("bytes")
            .and_then(serde_json::Value::as_u64)
            .and_then(|bytes| usize::try_from(bytes).ok())
            .filter(|bytes| *bytes > 0 && *bytes <= MAX_RESOURCE_BYTES)
            .ok_or_else(|| ThemeStoreError::invalid_catalog("The theme descriptor does not verify."))?;
        let mime = row.get("mime")
            .and_then(serde_json::Value::as_str)
            .filter(|mime| matches!(*mime, "image/png" | "font/ttf" | "font/otf"))
            .ok_or_else(|| ThemeStoreError::invalid_catalog("The theme descriptor does not verify."))?;
        found = Some((digest.to_owned(), bytes, mime.to_owned()));
    }
    found.ok_or_else(|| ThemeStoreError::not_found("That theme resource is not available."))
}

fn is_hex64(value: &str) -> bool {
    value.len() == 64
        && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn read_legacy_source_blocking(
    engine: &ThemeAssetCatalog,
    reference: &CustomThemeReference,
) -> Result<InstalledTheme, ThemeStoreError> {
    let entry = engine
        .entries()?
        .into_iter()
        .find(|entry| entry.reference == *reference)
        .ok_or_else(|| ThemeStoreError::not_found("That theme version is not installed."))?;
    if entry.prepared.is_some() {
        return Err(ThemeStoreError::not_found("This theme has no legacy source."));
    }
    installed_from_entry(engine, &entry)
}

fn list_blocking(engine: &ThemeAssetCatalog) -> Result<Vec<InstalledTheme>, ThemeStoreError> {
    let mut installed = Vec::new();
    for entry in engine.entries()? {
        installed.push(installed_from_entry(engine, &entry)?);
    }
    Ok(installed)
}

fn install_blocking(
    engine: &ThemeAssetCatalog,
    source: &[u8],
) -> Result<(InstalledTheme, bool), ThemeStoreError> {
    let source = std::str::from_utf8(source)
        .map_err(|_| ThemeStoreError::invalid_package("The theme package must be UTF-8 text."))?;
    if !source_within_budget(source) {
        return Err(ThemeStoreError::invalid_package(
            "This theme source exceeds its bounded size limit.",
        ));
    }
    let (package, reference, kind, raw) = decode_install_source(source)?;
    let (entry, committed) = engine.import_raw(kind, &raw, package, reference)?;
    Ok((installed_from_entry(engine, &entry)?, committed))
}

fn remove_blocking(
    engine: &ThemeAssetCatalog,
    reference: &CustomThemeReference,
    in_use: &[CustomThemeReference],
) -> Result<(), ThemeStoreError> {
    match engine.remove(reference, in_use) {
        Ok(true) => Ok(()),
        Ok(false) => Err(ThemeStoreError::not_found("That theme version is not installed.")),
        Err(ThemeAssetCatalogError::Stale) => Err(ThemeStoreError::conflict(
            "The installed theme changed since this reference was made. Reload before removing it.",
        )),
        Err(error) => Err(error.into()),
    }
}

/// Copy one schema-1 catalog into the v2 index and raw objects, once.
fn migrate_if_needed(
    root: &Path,
    engine: &ThemeAssetCatalog,
) -> Result<bool, ThemeStoreError> {
    if engine.has_index()? {
        return Ok(false);
    }
    let Some(legacy) = read_legacy_catalog(root)? else {
        return Ok(false);
    };
    if legacy.themes.is_empty() {
        return Ok(false);
    }
    let mut seen = HashSet::with_capacity(legacy.themes.len());
    let mut imports = Vec::with_capacity(legacy.themes.len());
    // Validate every row and stage nothing until the whole input is known good.
    for entry in &legacy.themes {
        let (package, reference, kind, raw) = decode_install_source(&entry.source).map_err(|_| {
            ThemeStoreError::invalid_catalog(
                "The saved theme catalog contains an invalid package. Repair or remove the legacy catalog file.",
            )
        })?;
        if !seen.insert((package.id.clone(), package.version.clone())) {
            return Err(ThemeStoreError::invalid_catalog(
                "The saved theme catalog contains a duplicate package id and version.",
            ));
        }
        imports.push(CatalogImport { kind, raw, package, reference });
    }
    Ok(engine.commit_migrated(&imports)?)
}

fn read_legacy_catalog(root: &Path) -> Result<Option<LegacyCatalog>, ThemeStoreError> {
    let path = root.join(LEGACY_CATALOG_FILE_NAME);
    let meta = match std::fs::symlink_metadata(&path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(error) => {
            return Err(ThemeStoreError::io(format!(
                "Could not inspect the legacy theme catalog ({:?}).",
                error.kind()
            )))
        }
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(ThemeStoreError::invalid_catalog(
            "The legacy theme catalog must be a regular local file, not a symlink or directory.",
        ));
    }
    if meta.len() > MAX_LEGACY_CATALOG_BYTES {
        return Err(ThemeStoreError::invalid_catalog(
            "The legacy theme catalog exceeds its size limit.",
        ));
    }
    let file = std::fs::File::open(&path).map_err(|error| {
        ThemeStoreError::io(format!(
            "Could not open the legacy theme catalog ({:?}).",
            error.kind()
        ))
    })?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(MAX_LEGACY_CATALOG_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| {
            ThemeStoreError::io(format!(
                "Could not read the legacy theme catalog ({:?}).",
                error.kind()
            ))
        })?;
    if bytes.len() as u64 > MAX_LEGACY_CATALOG_BYTES {
        return Err(ThemeStoreError::invalid_catalog(
            "The legacy theme catalog exceeds its size limit.",
        ));
    }
    let catalog: LegacyCatalog = serde_json::from_slice(&bytes).map_err(|_| {
        ThemeStoreError::invalid_catalog(
            "The saved theme catalog is not a valid schema 1 catalog document.",
        )
    })?;
    if catalog.schema != 1 {
        return Err(ThemeStoreError::invalid_catalog(
            "The saved theme catalog uses an unsupported schema version.",
        ));
    }
    if catalog.themes.len() > MAX_LEGACY_ENTRIES {
        return Err(ThemeStoreError::invalid_catalog(format!(
            "The saved theme catalog holds more than {MAX_LEGACY_ENTRIES} packages."
        )));
    }
    Ok(Some(catalog))
}

/// Build the legacy wire row from the authoritative raw object and index metadata.
fn installed_from_entry(
    engine: &ThemeAssetCatalog,
    entry: &CatalogEntry,
) -> Result<InstalledTheme, ThemeStoreError> {
    let raw = engine.read_entry_raw(entry)?;
    let source = match entry.format {
        crate::theme_asset_catalog::IndexFormat::Json => String::from_utf8(raw.clone())
            .map_err(|_| ThemeStoreError::invalid_catalog(
                "A stored theme package is not valid UTF-8 text.",
            ))?,
        crate::theme_asset_catalog::IndexFormat::Archive => {
            format!("{SOURCE_PREFIX}{}", STANDARD.encode(&raw))
        }
    };
    let (package, reference, kind, reparsed) = decode_install_source(&source).map_err(|_| {
        ThemeStoreError::invalid_catalog(
            "A stored theme package does not match the catalog. Repair or remove the catalog.",
        )
    })?;
    if kind != entry.format.raw_kind()
        || reparsed != raw
        || package != entry.package
        || reference != entry.reference
    {
        return Err(ThemeStoreError::invalid_catalog(
            "A stored theme package does not match the catalog. Repair or remove the catalog.",
        ));
    }
    Ok(InstalledTheme { package, reference, source })
}

fn digest(bytes: &[u8]) -> String {
    let mut hash = Sha256::new();
    hash.update(bytes);
    hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn source_within_budget(source: &str) -> bool {
    let limit = if source.starts_with(SOURCE_PREFIX) {
        MAX_ARCHIVE_SOURCE_BYTES
    } else {
        MAX_THEME_PACKAGE_BYTES
    };
    source.len() <= limit
}

/// The single installed-source decoder for installs, migration and every catalog read.
///
/// Returns the parsed package, its derived reference, the raw object kind and the exact bytes that
/// must be stored. A JSON source keeps its exact UTF-8 bytes; an archive source is decoded from its
/// canonical base64 to the exact ZIP bytes.
fn decode_install_source(
    source: &str,
) -> Result<(ThemePackage, CustomThemeReference, RawKind, Vec<u8>), ThemeStoreError> {
    if source.starts_with(SOURCE_PREFIX) {
        let prepared = inspect_style_theme_source(source).map_err(ThemeStoreError::invalid_package)?;
        let encoded = &source[SOURCE_PREFIX.len()..];
        let raw = STANDARD.decode(encoded).map_err(|_| {
            ThemeStoreError::invalid_package("The theme archive source is not valid base64.")
        })?;
        // Canonical spelling only, matching the parser's accepted source exactly.
        if STANDARD.encode(&raw) != encoded {
            return Err(ThemeStoreError::invalid_package(
                "The theme archive source is not canonical base64.",
            ));
        }
        let reference = CustomThemeReference {
            id: prepared.package.id.clone(),
            version: prepared.package.version.clone(),
            digest: prepared.digest,
        };
        Ok((prepared.package, reference, RawKind::Zip, raw))
    } else {
        let package = parse_theme_package(source.as_bytes())
            .ok_or_else(|| ThemeStoreError::invalid_package(JSON_INVALID))?;
        let raw = source.as_bytes().to_vec();
        let reference = CustomThemeReference {
            id: package.id.clone(),
            version: package.version.clone(),
            digest: digest(&raw),
        };
        Ok((package, reference, RawKind::Json, raw))
    }
}

/// Test-only prepared archive built from the committed fixture ZIP. Never a production bypass:
/// review tests use this instead of running the asset worker binary through `current_exe`.
#[cfg(test)]
pub(crate) fn prepared_fixture() -> PreparedThemeArchive {
    tests::prepared_from(tests::PREPARED_FIXTURE)
}

#[cfg(test)]
pub(crate) mod test_support {
    use serde_json::Value;
    use zdeck_plugin_host::theme_archive::inspect_style_theme_archive;

    const PACKAGE: &[u8] = include_bytes!("../../tests/fixtures/theme-packages/midnight-maze.json");

    fn crc32(bytes: &[u8]) -> u32 {
        let mut crc = 0xffff_ffffu32;
        for byte in bytes {
            crc ^= *byte as u32;
            for _ in 0..8 {
                crc = if crc & 1 != 0 { (crc >> 1) ^ 0xedb8_8320 } else { crc >> 1 };
            }
        }
        !crc
    }

    fn push_u16(output: &mut Vec<u8>, value: u16) {
        output.extend_from_slice(&value.to_le_bytes());
    }

    fn push_u32(output: &mut Vec<u8>, value: u32) {
        output.extend_from_slice(&value.to_le_bytes());
    }

    fn manifest() -> Vec<u8> {
        let fallback: Value = serde_json::from_slice(PACKAGE).unwrap();
        serde_json::to_vec(&serde_json::json!({
            "schema": 2,
            "kind": "zdeck-theme",
            "fallback": fallback,
            "presentation": {
                "sliderAxis": "horizontal",
                "rules": [{
                    "match": {},
                    "defaultColumns": 1,
                    "defaultRows": 1,
                    "minColumns": 1,
                    "minRows": 1,
                    "maxColumns": 4,
                    "maxRows": 24,
                    "shape": "auto"
                }]
            },
            "stylesheet": "surface.css",
            "license": "LICENSE.txt",
            "assets": []
        }))
        .unwrap()
    }

    /// Minimal comment-free ZIP32 with stored entries, matching the native test fixture needs.
    pub(crate) fn stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut output = Vec::new();
        let mut central = Vec::new();
        for (name, bytes) in entries {
            let offset = output.len() as u32;
            let crc = crc32(bytes);
            push_u32(&mut output, 0x0403_4b50);
            push_u16(&mut output, 20);
            push_u16(&mut output, 0);
            push_u16(&mut output, 0);
            push_u16(&mut output, 0);
            push_u16(&mut output, 0);
            push_u32(&mut output, crc);
            push_u32(&mut output, bytes.len() as u32);
            push_u32(&mut output, bytes.len() as u32);
            push_u16(&mut output, name.len() as u16);
            push_u16(&mut output, 0);
            output.extend_from_slice(name.as_bytes());
            output.extend_from_slice(bytes);

            push_u32(&mut central, 0x0201_4b50);
            push_u16(&mut central, 20);
            push_u16(&mut central, 20);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u32(&mut central, crc);
            push_u32(&mut central, bytes.len() as u32);
            push_u32(&mut central, bytes.len() as u32);
            push_u16(&mut central, name.len() as u16);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u16(&mut central, 0);
            push_u32(&mut central, 0);
            push_u32(&mut central, offset);
            central.extend_from_slice(name.as_bytes());
        }
        let start = output.len() as u32;
        output.extend_from_slice(&central);
        push_u32(&mut output, 0x0605_4b50);
        push_u16(&mut output, 0);
        push_u16(&mut output, 0);
        push_u16(&mut output, entries.len() as u16);
        push_u16(&mut output, entries.len() as u16);
        push_u32(&mut output, central.len() as u32);
        push_u32(&mut output, start);
        push_u16(&mut output, 0);
        output
    }

    pub(crate) fn archive(css: &[u8], license: &[u8]) -> Vec<u8> {
        let manifest = manifest();
        stored_zip(&[
            ("manifest.json", &manifest),
            ("surface.css", css),
            ("LICENSE.txt", license),
        ])
    }

    pub(crate) fn source(css: &[u8], license: &[u8]) -> String {
        inspect_style_theme_archive(&archive(css, license)).unwrap().source
    }

    pub(crate) fn valid_source() -> String {
        source(b".deck { color: #eef2ff; }\n", b"MIT\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme_asset_catalog::{INDEX_FILE_NAME, MAX_CATALOG_ENTRIES, MAX_INDEX_BYTES};
    use crate::theme_asset_prepare::{
        PreparedThemeArchive, PreparedThemeAsset, PreparedThemeAssetDescriptor,
        PreparedThemeUrl,
    };
    use serde_json::json;
    use sha2::{Digest, Sha256};
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicU64, Ordering};
    use zdeck_plugin_host::theme_asset_archive::{inspect_asset_theme_archive, AssetKind};

    const FIXTURE: &[u8] = include_bytes!("../../tests/fixtures/theme-packages/midnight-maze.json");
    pub(super) const PREPARED_FIXTURE: &[u8] = include_bytes!("../tests/fixtures/theme-assets/minimal.zip");

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    struct TempDir(PathBuf);

    impl TempDir {
        fn new() -> Self {
            let path = std::env::temp_dir().join(format!(
                "theme-store-test-{}-{}",
                std::process::id(),
                TEMP_COUNTER.fetch_add(1, Ordering::SeqCst)
            ));
            std::fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn store(&self) -> ThemeStore {
            ThemeStore::new(self.0.clone())
        }

        fn v1(&self) -> PathBuf {
            self.0.join(LEGACY_CATALOG_FILE_NAME)
        }

        fn v2(&self) -> PathBuf {
            self.0.join(INDEX_FILE_NAME)
        }

        fn raw(&self, kind: RawKind, digest: &str) -> PathBuf {
            self.0
                .join("theme-assets")
                .join("raw")
                .join(format!("{digest}.{}", match kind {
                    RawKind::Json => "json",
                    RawKind::Zip => "zip",
                }))
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn package(id: &str, version: &str) -> Vec<u8> {
        let mut value: serde_json::Value = serde_json::from_slice(FIXTURE).unwrap();
        value["id"] = json!(id);
        value["version"] = json!(version);
        serde_json::to_vec(&value).unwrap()
    }

    fn sha256_hex(bytes: &[u8]) -> String {
        let mut hash = Sha256::new();
        hash.update(bytes);
        hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
    }

    fn legacy_catalog(sources: &[&str]) -> Vec<u8> {
        let themes: Vec<_> = sources.iter().map(|source| json!({ "source": source })).collect();
        serde_json::to_vec(&json!({ "schema": 1, "themes": themes })).unwrap()
    }

    fn v2_index(dir: &TempDir) -> serde_json::Value {
        serde_json::from_slice(&std::fs::read(dir.v2()).unwrap()).unwrap()
    }

    fn stored_mime(kind: AssetKind) -> &'static str {
        match kind {
            AssetKind::Ttf => "font/ttf",
            AssetKind::Otf => "font/otf",
            AssetKind::Png | AssetKind::Jpeg | AssetKind::Webp => "image/png",
        }
    }

    fn row_kind(kind: AssetKind) -> &'static str {
        match kind {
            AssetKind::Ttf | AssetKind::Otf => "font",
            AssetKind::Png | AssetKind::Jpeg | AssetKind::Webp => "image",
        }
    }

    /// Test-only prepared result; the fixture asset is already a normalized 2x2 PNG.
    pub(super) fn prepared_from(original: &[u8]) -> PreparedThemeArchive {
        let inspected = inspect_asset_theme_archive(original).expect("fixture archive");
        let mut keys: HashMap<String, String> = HashMap::new();
        let mut rows = Vec::new();
        let mut assets = Vec::new();
        for (index, declared) in inspected.assets.iter().enumerate() {
            let key = format!("a{index}");
            let bytes = declared.bytes.clone();
            rows.push(PreparedThemeAssetDescriptor {
                key: key.clone(),
                kind: row_kind(declared.kind),
                mime: stored_mime(declared.kind),
                digest: sha256_hex(&bytes),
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
            validator_version: crate::theme_asset_prepare::VALIDATOR_VERSION,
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
        let descriptor_digest = sha256_hex(&descriptor_bytes);
        PreparedThemeArchive { descriptor, descriptor_bytes, descriptor_digest, assets }
    }

    #[tokio::test]
    async fn constructor_and_missing_catalog_write_nothing() {
        let dir = TempDir::new();
        let store = dir.store();
        assert!(store.list().await.unwrap().is_empty());
        assert!(!dir.v2().exists());
        assert!(!dir.v1().exists());
        assert!(!dir.0.join("theme-assets").exists());
    }

    #[tokio::test]
    async fn restart_round_trip_keeps_exact_source_and_digest() {
        let dir = TempDir::new();
        let installed = dir.store().install(FIXTURE).await.unwrap();
        assert_eq!(installed.package.id, "midnight-maze");
        assert_eq!(installed.source.as_bytes(), FIXTURE);
        assert_eq!(installed.reference.digest, sha256_hex(FIXTURE));

        let restarted = dir.store();
        assert_eq!(restarted.list().await.unwrap(), vec![installed.clone()]);

        let index = v2_index(&dir);
        assert_eq!(index["schema"], 2);
        assert_eq!(index["themes"][0]["format"], "json");
        assert_eq!(index["themes"][0]["rawBytes"], FIXTURE.len());
        assert!(index["themes"][0]["prepared"].is_null());
        assert!(index["themes"][0].get("source").is_none());
        assert_eq!(
            std::fs::read(dir.raw(RawKind::Json, &installed.reference.digest)).unwrap(),
            FIXTURE
        );
        assert!(!dir.v1().exists());
    }

    #[tokio::test]
    async fn exact_duplicate_install_is_idempotent_without_rewrite() {
        let dir = TempDir::new();
        let store = dir.store();
        store.install(FIXTURE).await.unwrap();
        let before = std::fs::read(dir.v2()).unwrap();
        let again = store.install(FIXTURE).await.unwrap();
        assert_eq!(std::fs::read(dir.v2()).unwrap(), before);
        assert_eq!(store.list().await.unwrap(), vec![again]);
    }

    #[tokio::test]
    async fn same_id_and_version_with_a_different_digest_is_a_visible_conflict() {
        let dir = TempDir::new();
        let store = dir.store();
        store.install(&package("maze-one", "1.0.0")).await.unwrap();
        let before = std::fs::read(dir.v2()).unwrap();
        let mut changed: serde_json::Value =
            serde_json::from_slice(&package("maze-one", "1.0.0")).unwrap();
        changed["name"] = json!("Changed Name");
        let changed = serde_json::to_vec(&changed).unwrap();
        assert!(matches!(
            store.install(&changed).await,
            Err(ThemeStoreError::Conflict { .. })
        ));
        assert_eq!(std::fs::read(dir.v2()).unwrap(), before);
        assert_eq!(store.list().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn multiple_versions_of_one_id_coexist() {
        let dir = TempDir::new();
        let store = dir.store();
        store.install(&package("maze", "1.0.0")).await.unwrap();
        store.install(&package("maze", "1.0.1")).await.unwrap();
        let versions: Vec<_> = dir
            .store()
            .list()
            .await
            .unwrap()
            .into_iter()
            .map(|theme| theme.package.version)
            .collect();
        assert_eq!(versions, ["1.0.0", "1.0.1"]);
    }

    #[tokio::test]
    async fn rejects_invalid_and_oversized_packages_without_writing() {
        let dir = TempDir::new();
        let store = dir.store();
        let mut oversized = FIXTURE.to_vec();
        oversized.resize(MAX_THEME_PACKAGE_BYTES + 1, b' ');
        let mut wrong_id: serde_json::Value = serde_json::from_slice(FIXTURE).unwrap();
        wrong_id["id"] = json!("Bad Id");
        let wrong_id = serde_json::to_vec(&wrong_id).unwrap();
        for bytes in [
            b"not json".as_slice(),
            b"{}".as_slice(),
            oversized.as_slice(),
            wrong_id.as_slice(),
        ] {
            assert!(matches!(
                store.install(bytes).await,
                Err(ThemeStoreError::InvalidPackage { .. })
            ));
        }
        assert!(store.list().await.unwrap().is_empty());
        assert!(!dir.v2().exists());
    }

    #[tokio::test]
    async fn entry_limit_counts_both_formats_in_one_namespace() {
        let dir = TempDir::new();
        let store = dir.store();
        store.install(test_support::valid_source().as_bytes()).await.unwrap();
        for index in 0..(MAX_CATALOG_ENTRIES - 1) {
            store
                .install(&package(&format!("maze-{index}"), "1.0.0"))
                .await
                .unwrap();
        }
        let before = std::fs::read(dir.v2()).unwrap();
        assert!(matches!(
            store.install(&package("one-too-many", "1.0.0")).await,
            Err(ThemeStoreError::LimitReached { .. })
        ));
        assert_eq!(std::fs::read(dir.v2()).unwrap(), before);
        assert_eq!(store.list().await.unwrap().len(), MAX_CATALOG_ENTRIES);
    }

    #[tokio::test]
    async fn index_metadata_fits_while_raw_bytes_are_separate_objects() {
        let dir = TempDir::new();
        let store = dir.store();
        for index in 0..MAX_CATALOG_ENTRIES {
            let mut bytes = package(&format!("maze-{index}"), "1.0.0");
            bytes.resize(MAX_THEME_PACKAGE_BYTES, b' ');
            store.install(&bytes).await.unwrap();
        }
        let index = std::fs::metadata(dir.v2()).unwrap().len() as usize;
        assert!(index <= MAX_INDEX_BYTES, "index metadata must stay bounded");
        assert!(index < MAX_THEME_PACKAGE_BYTES * MAX_CATALOG_ENTRIES);
        assert_eq!(
            std::fs::read_dir(dir.0.join("theme-assets").join("raw"))
                .unwrap()
                .count(),
            MAX_CATALOG_ENTRIES
        );
        assert!(matches!(
            store.install(&package("one-too-many", "1.0.0")).await,
            Err(ThemeStoreError::LimitReached { .. })
        ));
    }

    #[tokio::test]
    async fn oversized_v2_is_rejected_and_preserved() {
        let dir = TempDir::new();
        let bytes = vec![b' '; MAX_INDEX_BYTES + 1];
        std::fs::write(dir.v2(), &bytes).unwrap();
        let store = dir.store();
        assert!(matches!(
            store.list().await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert!(matches!(
            store.install(FIXTURE).await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert_eq!(std::fs::read(dir.v2()).unwrap(), bytes);
    }

    #[tokio::test]
    async fn malformed_v2_is_preserved_and_never_treated_as_empty() {
        let dir = TempDir::new();
        let bytes = b"{ this is not a catalog".to_vec();
        std::fs::write(dir.v2(), &bytes).unwrap();
        let store = dir.store();
        assert!(matches!(
            store.list().await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert!(matches!(
            store.install(FIXTURE).await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert_eq!(std::fs::read(dir.v2()).unwrap(), bytes);
    }

    #[tokio::test]
    async fn invalid_v2_entries_unknown_fields_and_schema_fail_visibly() {
        for bytes in [
            serde_json::to_vec(&json!({ "schema": 1, "themes": [] })).unwrap(),
            serde_json::to_vec(&json!({ "schema": 2, "themes": [], "extra": true })).unwrap(),
            serde_json::to_vec(&json!({ "schema": 2, "themes": [{ "package": {}, "reference": {}, "format": "json", "rawBytes": 1, "prepared": null, "source": "x" }] })).unwrap(),
        ] {
            let dir = TempDir::new();
            std::fs::write(dir.v2(), &bytes).unwrap();
            assert!(matches!(
                dir.store().list().await,
                Err(ThemeStoreError::InvalidCatalog { .. })
            ));
            assert_eq!(std::fs::read(dir.v2()).unwrap(), bytes);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn symlinked_catalog_is_rejected_without_following_or_rewriting_it() {
        use std::os::unix::fs::symlink;
        let dir = TempDir::new();
        let target = dir.0.join("target.json");
        std::fs::write(&target, b"{}").unwrap();
        symlink(&target, dir.v2()).unwrap();
        let store = dir.store();
        assert!(matches!(
            store.list().await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert!(store.install(FIXTURE).await.is_err());
        assert_eq!(std::fs::read(&target).unwrap(), b"{}");
        assert!(std::fs::symlink_metadata(dir.v2()).unwrap().file_type().is_symlink());
    }

    #[tokio::test]
    async fn directory_at_the_catalog_path_is_rejected() {
        let dir = TempDir::new();
        std::fs::create_dir(dir.v2()).unwrap();
        let store = dir.store();
        assert!(matches!(
            store.list().await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert!(store.install(FIXTURE).await.is_err());
        assert!(dir.v2().is_dir());
    }

    #[tokio::test]
    async fn removal_is_refused_while_a_trusted_reference_is_in_use() {
        let dir = TempDir::new();
        let store = dir.store();
        let installed = store.install(FIXTURE).await.unwrap();
        let before = std::fs::read(dir.v2()).unwrap();
        assert!(matches!(
            store.remove(&installed.reference, std::slice::from_ref(&installed.reference)).await,
            Err(ThemeStoreError::InUse { .. })
        ));
        assert_eq!(std::fs::read(dir.v2()).unwrap(), before);
        assert_eq!(store.list().await.unwrap().len(), 1);

        let mut stale = installed.reference.clone();
        stale.digest = "0".repeat(64);
        assert!(matches!(
            store.remove(&stale, &[]).await,
            Err(ThemeStoreError::Conflict { .. })
        ));
        assert_eq!(store.list().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn successful_removal_persists_and_retains_raw_objects() {
        let dir = TempDir::new();
        let store = dir.store();
        let installed = store.install(FIXTURE).await.unwrap();
        store.remove(&installed.reference, &[]).await.unwrap();
        assert!(store.list().await.unwrap().is_empty());
        assert!(dir.store().list().await.unwrap().is_empty());
        assert!(
            dir.raw(RawKind::Json, &installed.reference.digest).is_file(),
            "removal never deletes reachable raw bytes"
        );
        assert!(matches!(
            store.remove(&installed.reference, &[]).await,
            Err(ThemeStoreError::NotFound { .. })
        ));
    }

    #[tokio::test]
    async fn failed_index_commit_leaves_the_previous_catalog_healthy() {
        let dir = TempDir::new();
        let store = dir.store();
        store.install(&package("maze", "1.0.0")).await.unwrap();
        let before = std::fs::read(dir.v2()).unwrap();
        store.engine.fail_next_index_commit();
        assert!(matches!(
            store.install(&package("maze", "1.0.1")).await,
            Err(ThemeStoreError::Io { .. })
        ));
        assert_eq!(std::fs::read(dir.v2()).unwrap(), before);
        assert_eq!(store.list().await.unwrap().len(), 1);

        store.install(&package("maze", "1.0.1")).await.unwrap();
        assert_eq!(store.list().await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn archive_install_round_trips_exact_zip_and_canonical_source() {
        let dir = TempDir::new();
        let store = dir.store();
        let css = format!("/*{}*/\n.deck {{ color: red; }}\n", "x".repeat(20 * 1024));
        let bytes = test_support::archive(css.as_bytes(), b"MIT\n");
        let source = test_support::source(css.as_bytes(), b"MIT\n");
        assert!(source.len() > MAX_THEME_PACKAGE_BYTES);

        let installed = store.install(source.as_bytes()).await.unwrap();
        assert_eq!(installed.package.id, "midnight-maze");
        assert_eq!(installed.source, source);
        assert_eq!(installed.reference.digest, sha256_hex(&bytes));
        assert_ne!(installed.reference.digest, sha256_hex(source.as_bytes()));

        let restarted = dir.store();
        assert_eq!(restarted.list().await.unwrap(), vec![installed.clone()]);
        let index = v2_index(&dir);
        assert_eq!(index["themes"][0]["format"], "archive");
        assert!(index["themes"][0].get("source").is_none());
        assert_eq!(
            std::fs::read(dir.raw(RawKind::Zip, &installed.reference.digest)).unwrap(),
            bytes
        );
    }

    #[tokio::test]
    async fn archive_duplicate_is_idempotent_and_content_change_is_a_conflict() {
        let dir = TempDir::new();
        let store = dir.store();
        let first = test_support::source(b".deck { color: red; }\n", b"MIT\n");
        let second = test_support::source(b".deck { color: blue; }\n", b"MIT\n");
        store.install(first.as_bytes()).await.unwrap();
        let before = std::fs::read(dir.v2()).unwrap();

        let again = store.install(first.as_bytes()).await.unwrap();
        assert_eq!(again.source, first);
        assert_eq!(std::fs::read(dir.v2()).unwrap(), before);

        assert!(matches!(
            store.install(second.as_bytes()).await,
            Err(ThemeStoreError::Conflict { .. })
        ));
        assert_eq!(std::fs::read(dir.v2()).unwrap(), before);
        assert_eq!(store.list().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn corrupt_raw_object_is_visible_and_never_falls_back_to_an_old_source() {
        let dir = TempDir::new();
        let store = dir.store();
        let installed = store.install(FIXTURE).await.unwrap();
        let raw = dir.raw(RawKind::Json, &installed.reference.digest);
        let mut corrupt = FIXTURE.to_vec();
        corrupt[0] ^= 0xff;
        std::fs::write(&raw, &corrupt).unwrap();

        assert!(matches!(
            store.list().await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert!(matches!(
            store.install(FIXTURE).await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert_eq!(std::fs::read(&raw).unwrap(), corrupt);
    }

    #[tokio::test]
    async fn migration_preserves_v1_exact_and_keeps_json_and_zip_raw_bytes() {
        let dir = TempDir::new();
        let archive = test_support::archive(b".deck { color: red; }\n", b"MIT\n");
        let archive_source = test_support::source(b".deck { color: red; }\n", b"MIT\n");
        let json = package("maze-json", "1.0.0");
        let json_source = std::str::from_utf8(&json).unwrap();
        let legacy = legacy_catalog(&[json_source, &archive_source]);
        std::fs::write(dir.v1(), &legacy).unwrap();

        let rows = dir.store().list().await.unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].source.as_bytes(), json.as_slice());
        assert_eq!(rows[1].source, archive_source);
        assert_eq!(std::fs::read(dir.v1()).unwrap(), legacy, "v1 must stay byte-exact");
        assert!(dir.v2().is_file());
        assert_eq!(
            std::fs::read(dir.raw(RawKind::Json, &rows[0].reference.digest)).unwrap(),
            json
        );
        assert_eq!(
            std::fs::read(dir.raw(RawKind::Zip, &rows[1].reference.digest)).unwrap(),
            archive
        );
        let index = std::fs::read(dir.v2()).unwrap();

        // A fresh store reads only v2 now; a second pass never rewrites the index.
        assert_eq!(dir.store().list().await.unwrap(), rows);
        assert_eq!(std::fs::read(dir.v2()).unwrap(), index);
        let v2 = v2_index(&dir);
        assert_eq!(v2["schema"], 2);
        assert_eq!(v2["themes"].as_array().unwrap().len(), 2);
        assert!(v2["themes"].as_array().unwrap().iter().all(|row| row["prepared"].is_null()));
    }

    #[tokio::test]
    async fn invalid_v1_commits_nothing_and_preserves_the_source() {
        let dir = TempDir::new();
        let legacy = legacy_catalog(&["not json"]);
        std::fs::write(dir.v1(), &legacy).unwrap();
        let store = dir.store();
        assert!(matches!(
            store.list().await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert!(matches!(
            store.install(FIXTURE).await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert!(!dir.v2().exists());
        assert_eq!(std::fs::read(dir.v1()).unwrap(), legacy);
    }

    #[test]
    fn resource_rows_reject_duplicate_keys_and_unknown_mime_but_allow_shared_digests() {
        let row = json!({ "key": "a0", "digest": "a".repeat(64), "bytes": 10, "mime": "image/png" });
        let bytes = serde_json::to_vec(&json!({ "assets": [row.clone(), row.clone()] })).unwrap();
        assert!(descriptor_asset_row(&bytes, "a0").is_err());
        let mut second = row.clone();
        second["key"] = json!("a1");
        let bytes = serde_json::to_vec(&json!({ "assets": [row.clone(), second] })).unwrap();
        assert_eq!(descriptor_asset_row(&bytes, "a0").unwrap(), ("a".repeat(64), 10, "image/png".into()));
        let mut invalid = row;
        invalid["mime"] = json!("text/html");
        let bytes = serde_json::to_vec(&json!({ "assets": [invalid] })).unwrap();
        assert!(descriptor_asset_row(&bytes, "a0").is_err());
    }

    #[tokio::test]
    async fn malformed_or_oversized_legacy_inputs_never_commit_migration() {
        let source = std::str::from_utf8(FIXTURE).unwrap();
        for legacy in [
            legacy_catalog(&["zdeck-archive:abc="]),
            legacy_catalog(&[source, source]),
            legacy_catalog(&vec![source; 17]),
            vec![b' '; MAX_LEGACY_CATALOG_BYTES as usize + 1],
        ] {
            let dir = TempDir::new();
            std::fs::write(dir.v1(), &legacy).unwrap();
            assert!(matches!(dir.store().list().await, Err(ThemeStoreError::InvalidCatalog { .. })));
            assert!(!dir.v2().exists());
            assert_eq!(std::fs::read(dir.v1()).unwrap(), legacy);
        }
    }

    #[tokio::test]
    async fn empty_v1_lists_empty_without_writing_v2() {
        let dir = TempDir::new();
        let legacy = legacy_catalog(&[]);
        std::fs::write(dir.v1(), &legacy).unwrap();
        assert!(dir.store().list().await.unwrap().is_empty());
        assert!(!dir.v2().exists());
        assert_eq!(std::fs::read(dir.v1()).unwrap(), legacy);
    }

    #[tokio::test]
    async fn v2_is_authoritative_even_when_v1_changes() {
        let dir = TempDir::new();
        let installed = dir.store().install(FIXTURE).await.unwrap();
        let legacy = legacy_catalog(&[std::str::from_utf8(&package("maze-legacy", "1.0.0")).unwrap()]);
        std::fs::write(dir.v1(), &legacy).unwrap();
        assert_eq!(dir.store().list().await.unwrap(), vec![installed]);
    }

    #[tokio::test]
    async fn corrupt_v2_never_falls_back_to_a_valid_v1() {
        let dir = TempDir::new();
        let legacy = legacy_catalog(&[std::str::from_utf8(FIXTURE).unwrap()]);
        std::fs::write(dir.v1(), &legacy).unwrap();
        let corrupt = b"{ not a v2 index".to_vec();
        std::fs::write(dir.v2(), &corrupt).unwrap();
        let store = dir.store();
        assert!(matches!(
            store.list().await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert!(matches!(
            store.install(FIXTURE).await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        assert_eq!(std::fs::read(dir.v2()).unwrap(), corrupt);
        assert_eq!(std::fs::read(dir.v1()).unwrap(), legacy);
    }

    #[tokio::test]
    async fn failed_migration_commit_leaves_v1_authoritative_and_retries() {
        let dir = TempDir::new();
        let legacy = legacy_catalog(&[std::str::from_utf8(FIXTURE).unwrap()]);
        std::fs::write(dir.v1(), &legacy).unwrap();
        let store = dir.store();
        store.engine.fail_next_index_commit();
        assert!(matches!(
            store.list().await,
            Err(ThemeStoreError::Io { .. })
        ));
        assert!(!dir.v2().exists());
        assert_eq!(std::fs::read(dir.v1()).unwrap(), legacy);

        let rows = store.list().await.unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].source.as_bytes(), FIXTURE);
        assert!(dir.v2().is_file());
        assert_eq!(std::fs::read(dir.v1()).unwrap(), legacy);
    }

    #[tokio::test]
    async fn summary_keeps_legacy_json_and_archive_rows_bounded_without_hints() {
        let dir = TempDir::new();
        let store = dir.store();
        store.install(&package("maze-json", "1.0.0")).await.unwrap();
        store.install(test_support::valid_source().as_bytes()).await.unwrap();
        let summary = store.catalog_summary().await.unwrap();
        assert_eq!(summary.themes.len(), 2);
        assert!(summary.error.is_none());
        for row in &summary.themes {
            assert_eq!(row.availability, ThemeAvailability::Ready);
            assert!(row.error.is_none());
            assert!(row.descriptor_hint.is_none());
        }
        assert_eq!(summary.themes[0].format, IndexFormat::Json);
        assert_eq!(summary.themes[1].format, IndexFormat::Archive);
        let serialized = serde_json::to_vec(&summary).unwrap();
        assert!(serialized.len() <= MAX_SUMMARY_BYTES);
        assert!(!String::from_utf8(serialized).unwrap().contains("zdeck-archive:"));
        // The legacy list wire shape is unchanged.
        assert_eq!(store.list().await.unwrap().len(), 2);
    }

    #[tokio::test]
    async fn summary_marks_bad_raw_rows_unavailable_and_keeps_good_rows() {
        let dir = TempDir::new();
        let store = dir.store();
        let json = package("maze-json", "1.0.0");
        let installed = store.install(&json).await.unwrap();
        store.install(test_support::valid_source().as_bytes()).await.unwrap();
        let raw = dir.raw(RawKind::Json, &installed.reference.digest);
        let mut corrupt = json.clone();
        corrupt[0] ^= 0xff;
        std::fs::write(&raw, corrupt).unwrap();
        let summary = store.catalog_summary().await.unwrap();
        assert_eq!(summary.themes.len(), 2);
        assert_eq!(summary.themes[0].availability, ThemeAvailability::Unavailable);
        assert!(summary.themes[0].error.is_some());
        assert_eq!(summary.themes[1].availability, ThemeAvailability::Ready);
        assert!(summary.themes[1].error.is_none());
    }

    #[tokio::test]
    async fn summary_returns_the_typed_error_for_a_corrupt_index() {
        let dir = TempDir::new();
        std::fs::write(dir.v2(), b"{not json").unwrap();
        assert!(matches!(
            dir.store().catalog_summary().await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
    }

    #[tokio::test]
    async fn prepared_summary_and_resource_reads_use_exact_committed_hints() {
        let dir = TempDir::new();
        let store = dir.store();
        let prepared = prepared_from(PREPARED_FIXTURE);
        store.engine.install(PREPARED_FIXTURE, &prepared).unwrap();
        let summary = store.catalog_summary().await.unwrap();
        let row = &summary.themes[0];
        assert_eq!(row.availability, ThemeAvailability::Ready);
        assert_eq!(row.format, IndexFormat::Archive);
        let hint = row.descriptor_hint.as_ref().unwrap();
        assert_eq!(hint.validator_version, crate::theme_asset_prepare::VALIDATOR_VERSION);
        assert_eq!(hint.descriptor_digest, prepared.descriptor_digest);
        assert_eq!(hint.descriptor_bytes, prepared.descriptor_bytes.len());

        let descriptor = store
            .resource_descriptor(
                &row.reference,
                &hint.validator_version,
                &hint.descriptor_digest,
            )
            .await
            .unwrap();
        assert_eq!(descriptor, prepared.descriptor_bytes);
        let asset = store
            .resource_asset(
                &row.reference,
                &hint.validator_version,
                &hint.descriptor_digest,
                "a0",
            )
            .await
            .unwrap();
        assert_eq!(asset, prepared.assets[0].bytes);

        assert!(matches!(
            store
                .resource_asset(&row.reference, &hint.validator_version, &hint.descriptor_digest, "a16")
                .await,
            Err(ThemeStoreError::InvalidPackage { .. })
        ));
        assert!(matches!(
            store
                .resource_asset(&row.reference, &hint.validator_version, &hint.descriptor_digest, "a1")
                .await,
            Err(ThemeStoreError::NotFound { .. })
        ));
        assert!(matches!(
            store
                .resource_descriptor(&row.reference, &hint.validator_version, &"1".repeat(64))
                .await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        let mut bad_reference = row.reference.clone();
        bad_reference.digest = "0".repeat(64);
        assert!(matches!(
            store
                .resource_descriptor(&bad_reference, &hint.validator_version, &hint.descriptor_digest)
                .await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        let mut invalid_reference = row.reference.clone();
        invalid_reference.id.clear();
        assert!(matches!(
            store
                .resource_descriptor(&invalid_reference, &hint.validator_version, &hint.descriptor_digest)
                .await,
            Err(ThemeStoreError::InvalidPackage { .. })
        ));
        assert!(matches!(
            store
                .resource_descriptor(&row.reference, &hint.validator_version, "not-a-digest")
                .await,
            Err(ThemeStoreError::InvalidPackage { .. })
        ));
    }

    #[test]
    fn resource_keys_are_only_a0_through_a15() {
        for key in ["a0", "a1", "a15"] {
            assert!(valid_asset_key(key), "{key}");
        }
        for key in ["", "a", "a00", "a01", "a16", "b0", "a1x", "a999"] {
            assert!(!valid_asset_key(key), "{key}");
        }
    }

    #[tokio::test]
    async fn legacy_source_reads_each_exact_reference_and_refuses_prepared_rows() {
        let dir = TempDir::new();
        let store = dir.store();
        let json = store.install(&package("maze-json", "1.0.0")).await.unwrap();
        let terminal = include_bytes!("../../packages/themes/terminal.zdeck-theme.zip");
        let terminal_source = zdeck_plugin_host::theme_archive::inspect_style_theme_archive(terminal)
            .unwrap()
            .source;
        let archive = store.install(terminal_source.as_bytes()).await.unwrap();
        let prepared = prepared_from(PREPARED_FIXTURE);
        store.engine.install(PREPARED_FIXTURE, &prepared).unwrap();

        assert_eq!(store.read_legacy_source(&json.reference).await.unwrap(), json);
        assert_eq!(store.read_legacy_source(&archive.reference).await.unwrap(), archive);
        // Schema 3 is served only through a descriptor hint, never as base64 legacy source.
        assert!(matches!(
            store.read_legacy_source(&prepared.descriptor.reference).await,
            Err(ThemeStoreError::NotFound { .. })
        ));
        // Wrong digest is absent, not a corrupt catalog; malformed input is typed too.
        let mut wrong = json.reference.clone();
        wrong.digest = "0".repeat(64);
        assert!(matches!(
            store.read_legacy_source(&wrong).await,
            Err(ThemeStoreError::NotFound { .. })
        ));
        let mut malformed = json.reference.clone();
        malformed.id.clear();
        assert!(matches!(
            store.read_legacy_source(&malformed).await,
            Err(ThemeStoreError::InvalidPackage { .. })
        ));
    }

    #[tokio::test]
    async fn legacy_source_reports_corrupt_or_missing_raw_without_id_version_fallback() {
        let dir = TempDir::new();
        let store = dir.store();
        let installed = store.install(FIXTURE).await.unwrap();
        let raw = dir.raw(RawKind::Json, &installed.reference.digest);
        let mut corrupt = FIXTURE.to_vec();
        corrupt[0] ^= 0xff;
        std::fs::write(&raw, &corrupt).unwrap();
        assert!(matches!(
            store.read_legacy_source(&installed.reference).await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
        std::fs::remove_file(&raw).unwrap();
        assert!(matches!(
            store.read_legacy_source(&installed.reference).await,
            Err(ThemeStoreError::InvalidCatalog { .. })
        ));
    }

    #[tokio::test]
    async fn same_id_and_version_across_formats_is_one_namespace() {
        let dir = TempDir::new();
        let store = dir.store();
        let json = package("midnight-maze", "0.1.0");
        store.install(&json).await.unwrap();
        assert_eq!(store.list().await.unwrap()[0].package.id, "midnight-maze");
        assert!(matches!(
            store.install(test_support::valid_source().as_bytes()).await,
            Err(ThemeStoreError::Conflict { .. })
        ));
        assert_eq!(store.list().await.unwrap().len(), 1);
    }
}
