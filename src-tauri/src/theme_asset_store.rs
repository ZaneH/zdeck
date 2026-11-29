//! Immutable, digest-addressed persistence for prepared theme assets.
//!
//! Objects live below one native-owned root:
//!
//! ```text
//! <root>/raw/<originalDigest>.zip                                   # exact original archive
//! <root>/raw/<sourceDigest>.json                                    # exact JSON theme source
//! <root>/prepared/<originalDigest>/<validatorVersion>.<descriptorDigest>/
//!     descriptor.json
//!     <normalizedAssetDigest>                                       # no archive path names
//! <root>/.stage-<32 lowercase hex>                                    # private staging only
//! ```
//!
//! Every name is derived: a 64-lowercase-hex digest, an exact build constant, or a native random
//! staging id. Callers never pass a path, so a renderer or archive path cannot address a file.
//! This is an object layer, not a catalog: it has no index, no installation, no activation, no
//! "in use" accounting and no garbage collection. Objects published here are unreachable until a
//! future catalog commit references them; an orphan left by a crash is bounded and harmless here.
//!
//! Raw objects (`publish_raw`/`read_raw`) store exactly the bytes the caller handed over, bounded
//! per kind (JSON at `MAX_THEME_PACKAGE_BYTES`, ZIP at `MAX_ARCHIVE_BYTES`) and verified against
//! their SHA-256 digest. This layer does not parse or validate the format: the caller (the theme
//! store, which owns the parser) decides what bytes are admissible, and the raw destination name
//! comes from a trusted `RawKind`, never from a renderer or archive path.
//!
//! Publication is one bounded transaction: everything is written and fsynced in a private staging
//! directory, then the prepared generation appears under its final name by one same-parent
//! directory rename. Raw bytes are published by hard link (atomic, never overwrites); filesystems
//! without that operation fail visibly rather than publishing a partially written object. An existing destination is
//! reused only after it is verified byte-exact; bad existing bytes are reported, never replaced,
//! so a reimport has to be an explicit decision elsewhere. Any failure removes only the staging
//! directory this call created and leaves healthy objects untouched.
//!
//! The store also revalidates the whole pair at the boundary instead of trusting the caller:
//! `PreparedThemeArchive` fields are public and can be forged in process, so the original ZIP is
//! re-inspected and its manifest metadata, presentation, CSS bindings and per-asset descriptor
//! rows are compared with the prepared result. That keeps a prepared generation from one source
//! from being published under another source's identity. It is a consistency check, not an
//! attestation of authorship; a native-written cache is likewise not signed.
//!
//! Path safety: the root itself and every directory this module creates or opens below it must be
//! a real directory, and a published file must be a regular file; symlinks and Windows reparse
//! points (including junctions) are refused. These are metadata checks around `create_new`/
//! `symlink_metadata`, which are not a race-free `openat`/`O_NOFOLLOW` guarantee against a
//! same-user process rewriting the tree concurrently. Ancestors *above* the root (for example the
//! OS-owned app-data path, which may itself be a symlink on macOS) are deliberately not policed:
//! this module cannot prove them, so it documents the hardening gap rather than claiming it.
//!
//! All methods are synchronous and do file I/O; callers must run them on `spawn_blocking`, never
//! on the GUI thread.

use std::collections::HashMap;
use std::error::Error;
use std::fmt;
use std::fs::{File, Metadata, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::Value;
use sha2::{Digest, Sha256};
use zdeck_plugin_host::theme_asset_archive::{
    inspect_asset_theme_archive, AssetKind, MAX_ARCHIVE_BYTES,
};
use zdeck_plugin_host::theme_font::MAX_OUTPUT_BYTES as MAX_FONT_OUTPUT_BYTES;
use zdeck_plugin_host::theme_image::{MAX_DIMENSION, MAX_OUTPUT_BYTES as MAX_IMAGE_OUTPUT_BYTES, MAX_PIXELS};
use zdeck_schema::theme_package::MAX_THEME_PACKAGE_BYTES;

use crate::theme_asset_prepare::{PreparedThemeArchive, VALIDATOR_VERSION};

pub const MAX_DESCRIPTOR_BYTES: usize = 768 * 1024;
const MAX_TOTAL_ASSET_BYTES: usize = 32 * 1024 * 1024;
const MAX_ASSETS: usize = 16;
const STAGE_PREFIX: &str = ".stage-";

/// Typed, path-free failures. Nothing here reproduces archive bytes or parser diagnostics.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeAssetStoreError {
    /// The original bytes and the prepared result do not describe the same archive.
    InvalidInput,
    /// An input or object exceeded its bounded size.
    TooLarge,
    /// The addressed object is absent.
    Unavailable,
    /// A stored object exists but its bytes, size or type do not verify.
    Corrupt,
    /// A filesystem operation this layer performed failed.
    Io,
    /// A root, parent directory or destination is a link, reparse point or wrong file type.
    UnsafePath,
    /// The object store lock is poisoned.
    Locked,
    /// The OS random number generator failed, so a staging name cannot be trusted.
    Rng,
}

impl ThemeAssetStoreError {
    /// Stable machine code for callers and logs.
    pub fn code(self) -> &'static str {
        match self {
            Self::InvalidInput => "invalid_input",
            Self::TooLarge => "too_large",
            Self::Unavailable => "unavailable",
            Self::Corrupt => "corrupt",
            Self::Io => "io",
            Self::UnsafePath => "unsafe_path",
            Self::Locked => "locked",
            Self::Rng => "rng",
        }
    }

    /// Stable user-facing text. Never a path or decoder diagnostic.
    pub fn message(self) -> &'static str {
        match self {
            Self::InvalidInput => "The prepared theme does not match its original archive.",
            Self::TooLarge => "The theme object exceeds its size limit.",
            Self::Unavailable => "The stored theme object is unavailable.",
            Self::Corrupt => "A stored theme object does not match its digest.",
            Self::Io => "The theme object storage failed.",
            Self::UnsafePath => "Theme objects must be regular native-owned files.",
            Self::Locked => "Theme object storage is busy.",
            Self::Rng => "Could not create a secure theme staging directory.",
        }
    }
}

impl fmt::Display for ThemeAssetStoreError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.message())
    }
}

impl Error for ThemeAssetStoreError {}

/// Verified normalized asset bytes with the MIME type taken from the verified descriptor.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ThemeAssetBytes {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

/// Which raw source format an object holds, and therefore its extension and size bound.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RawKind {
    /// Exact JSON theme package source bytes.
    Json,
    /// Exact theme ZIP bytes (legacy schema-2 source or schema-3 original).
    Zip,
}

impl RawKind {
    fn extension(self) -> &'static str {
        match self {
            Self::Json => "json",
            Self::Zip => "zip",
        }
    }

    /// Raw storage bound; the caller may apply a stricter per-format policy on top.
    pub fn max_bytes(self) -> usize {
        match self {
            Self::Json => MAX_THEME_PACKAGE_BYTES,
            Self::Zip => MAX_ARCHIVE_BYTES,
        }
    }
}

/// Digest-addressed theme object store rooted at a native-owned directory.
pub struct ThemeAssetObjects {
    root: PathBuf,
    write_lock: Mutex<()>,
    #[cfg(test)]
    fail_on_write: std::sync::atomic::AtomicUsize,
}

impl ThemeAssetObjects {
    /// Construction performs no I/O and creates nothing.
    pub fn new(native_owned_root: PathBuf) -> Self {
        Self {
            root: native_owned_root,
            write_lock: Mutex::new(()),
            #[cfg(test)]
            fail_on_write: std::sync::atomic::AtomicUsize::new(0),
        }
    }

    /// Persist one prepared archive: exact original bytes plus the complete prepared generation.
    ///
    /// Idempotent. An exact duplicate verifies and returns without rewriting; a torn or foreign
    /// object at the same digest is a visible `Corrupt`/`UnsafePath` error, never overwritten.
    pub fn publish(
        &self,
        original_zip: &[u8],
        prepared: &PreparedThemeArchive,
    ) -> Result<(), ThemeAssetStoreError> {
        validate_pair(original_zip, prepared)?;
        let descriptor = &prepared.descriptor;

        let _guard = self.write_lock.lock().map_err(|_| ThemeAssetStoreError::Locked)?;
        self.ensure_root()?;
        let prepared_dir = self.guarded_child(&self.root, "prepared")?;
        let source_dir = self.guarded_child(&prepared_dir, &descriptor.reference.digest)?;
        let generation_name = format!("{VALIDATOR_VERSION}.{}", prepared.descriptor_digest);

        let stage = self.create_stage()?;
        let staged_raw = stage.path.join("original.zip");
        let staged_generation = stage.path.join("generation");
        std::fs::create_dir(&staged_generation).map_err(|_| ThemeAssetStoreError::Io)?;

        self.write_staged(&staged_raw, original_zip)?;
        self.write_staged(&staged_generation.join("descriptor.json"), &prepared.descriptor_bytes)?;
        let mut written = std::collections::HashSet::new();
        for asset in &prepared.assets {
            let digest = hex64_of(&asset.bytes);
            if written.insert(digest.clone()) {
                self.write_staged(&staged_generation.join(digest), &asset.bytes)?;
            }
        }
        sync_dir(&staged_generation);
        sync_dir(&stage.path);

        self.publish_raw_staged(
            RawKind::Zip,
            &staged_raw,
            original_zip.len(),
            &descriptor.reference.digest,
        )?;

        let generation_destination = source_dir.join(&generation_name);
        publish_generation(&staged_generation, &generation_destination, prepared)?;
        sync_dir(&source_dir);
        sync_dir(&prepared_dir);
        Ok(())
    }

    /// Persist one raw source object exactly as given and return its SHA-256 digest name.
    ///
    /// Format validity is the caller's policy: only emptiness, the per-kind bound and the digest
    /// are checked here. Idempotent; a torn or foreign object at the same digest is a visible
    /// `Corrupt`/`UnsafePath` error, never overwritten.
    pub fn publish_raw(
        &self,
        kind: RawKind,
        bytes: &[u8],
    ) -> Result<String, ThemeAssetStoreError> {
        let digest = raw_digest(kind, bytes)?;
        let _guard = self.write_lock.lock().map_err(|_| ThemeAssetStoreError::Locked)?;
        self.ensure_root()?;
        let stage = self.create_stage()?;
        let staged = stage.path.join("raw");
        self.write_staged(&staged, bytes)?;
        sync_dir(&stage.path);
        self.publish_raw_staged(kind, &staged, bytes.len(), &digest)?;
        Ok(digest)
    }

    /// Exact raw source bytes of one kind, verified against the digest that names them.
    pub fn read_raw(
        &self,
        kind: RawKind,
        digest: &str,
    ) -> Result<Vec<u8>, ThemeAssetStoreError> {
        if !is_hex64(digest) {
            return Err(ThemeAssetStoreError::InvalidInput);
        }
        guarded_dir(&self.root)?;
        let raw = guarded_dir(&self.root.join("raw"))?;
        read_verified(&raw.join(format!("{digest}.{}", kind.extension())), kind.max_bytes(), digest)
    }

    /// Link one already-staged raw file under `raw/`; the caller holds the write lock.
    fn publish_raw_staged(
        &self,
        kind: RawKind,
        staged: &Path,
        len: usize,
        digest: &str,
    ) -> Result<(), ThemeAssetStoreError> {
        let raw_dir = self.guarded_child(&self.root, "raw")?;
        let destination = raw_dir.join(format!("{digest}.{}", kind.extension()));
        publish_file_immutable(staged, &destination, len, digest)?;
        sync_dir(&raw_dir);
        Ok(())
    }

    /// Exact original archive bytes, verified against the digest that names them.
    pub fn read_original(&self, original_digest: &str) -> Result<Vec<u8>, ThemeAssetStoreError> {
        self.read_raw(RawKind::Zip, original_digest)
    }

    /// Exact serialized descriptor, verified against the descriptor digest that names it.
    pub fn read_descriptor(
        &self,
        original_digest: &str,
        descriptor_digest: &str,
    ) -> Result<Vec<u8>, ThemeAssetStoreError> {
        let path = self.generation_dir(original_digest, descriptor_digest)?;
        let bytes = read_verified(&path.join("descriptor.json"), MAX_DESCRIPTOR_BYTES, descriptor_digest)?;
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| ThemeAssetStoreError::Corrupt)?;
        if value.get("reference").and_then(|reference| reference.get("digest")).and_then(Value::as_str) != Some(original_digest)
            || value.get("validatorVersion").and_then(Value::as_str) != Some(VALIDATOR_VERSION)
            || value.get("schema").and_then(Value::as_u64) != Some(1) {
            return Err(ThemeAssetStoreError::Corrupt);
        }
        Ok(bytes)
    }

    /// One normalized asset addressed by descriptor digest and asset digest.
    ///
    /// The MIME type comes from the verified descriptor; the bytes are never decoded here and a
    /// missing or corrupt prepared object is `Unavailable`/`Corrupt`, never a raw fallback.
    pub fn read_asset(
        &self,
        original_digest: &str,
        descriptor_digest: &str,
        asset_digest: &str,
    ) -> Result<ThemeAssetBytes, ThemeAssetStoreError> {
        if !is_hex64(asset_digest) {
            return Err(ThemeAssetStoreError::InvalidInput);
        }
        let descriptor_bytes = self.read_descriptor(original_digest, descriptor_digest)?;
        let (mime, declared_bytes) = descriptor_asset(&descriptor_bytes, asset_digest)?;
        if declared_bytes > MAX_TOTAL_ASSET_BYTES {
            return Err(ThemeAssetStoreError::TooLarge);
        }
        let directory = self.generation_dir(original_digest, descriptor_digest)?;
        let bytes = read_verified(&directory.join(asset_digest), declared_bytes, asset_digest)?;
        Ok(ThemeAssetBytes { bytes, mime })
    }

    fn generation_dir(
        &self,
        original_digest: &str,
        descriptor_digest: &str,
    ) -> Result<PathBuf, ThemeAssetStoreError> {
        if !is_hex64(original_digest) || !is_hex64(descriptor_digest) {
            return Err(ThemeAssetStoreError::InvalidInput);
        }
        guarded_dir(&self.root)?;
        let prepared = guarded_dir(&self.root.join("prepared"))?;
        let source = guarded_dir(&prepared.join(original_digest))?;
        guarded_dir(&source.join(format!("{VALIDATOR_VERSION}.{descriptor_digest}")))
    }

    fn ensure_root(&self) -> Result<(), ThemeAssetStoreError> {
        match std::fs::symlink_metadata(&self.root) {
            Ok(meta) => require_real_dir(&meta),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                // shortcut: ancestors above the root may be links; only the root is policed.
                std::fs::create_dir_all(&self.root).map_err(|_| ThemeAssetStoreError::Io)?;
                std::fs::symlink_metadata(&self.root)
                    .map_err(|_| ThemeAssetStoreError::Io)
                    .and_then(|meta| require_real_dir(&meta))
            }
            Err(_) => Err(ThemeAssetStoreError::Io),
        }
    }

    /// Create or open one already-named child directory, refusing links and non-directories.
    fn guarded_child(&self, parent: &Path, name: &str) -> Result<PathBuf, ThemeAssetStoreError> {
        let path = parent.join(name);
        match std::fs::symlink_metadata(&path) {
            Ok(meta) => {
                require_real_dir(&meta)?;
                Ok(path)
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                std::fs::create_dir(&path).map_err(|_| ThemeAssetStoreError::Io)?;
                std::fs::symlink_metadata(&path)
                    .map_err(|_| ThemeAssetStoreError::Io)
                    .and_then(|meta| require_real_dir(&meta))
                    .map(|()| path)
            }
            Err(_) => Err(ThemeAssetStoreError::Io),
        }
    }

    fn create_stage(&self) -> Result<Stage, ThemeAssetStoreError> {
        for _ in 0..8 {
            let mut random = [0u8; 16];
            getrandom::fill(&mut random).map_err(|_| ThemeAssetStoreError::Rng)?;
            let id: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
            let path = self.root.join(format!("{STAGE_PREFIX}{id}"));
            match std::fs::create_dir(&path) {
                Ok(()) => return Ok(Stage { path }),
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(_) => return Err(ThemeAssetStoreError::Io),
            }
        }
        Err(ThemeAssetStoreError::Rng)
    }

    #[cfg(not(test))]
    fn write_staged(&self, path: &Path, bytes: &[u8]) -> Result<(), ThemeAssetStoreError> {
        write_new_synced(path, bytes)
    }

    #[cfg(test)]
    fn write_staged(&self, path: &Path, bytes: &[u8]) -> Result<(), ThemeAssetStoreError> {
        use std::sync::atomic::Ordering;
        let remaining = self.fail_on_write.load(Ordering::SeqCst);
        if remaining == 1 {
            self.fail_on_write.store(0, Ordering::SeqCst);
            // Simulate a torn write, then fail: the store must not publish or keep the stage.
            write_new_synced(path, &bytes[..bytes.len() / 2])?;
            return Err(ThemeAssetStoreError::Io);
        }
        if remaining > 1 {
            self.fail_on_write.store(remaining - 1, Ordering::SeqCst);
        }
        write_new_synced(path, bytes)
    }

    /// Test-only fault injection: fail on the Nth staged write from now. No production switch.
    #[cfg(test)]
    fn fail_after_writes(&self, writes: usize) {
        self.fail_on_write.store(writes, std::sync::atomic::Ordering::SeqCst);
    }
}

/// Removes the staging directory on every failure path.
struct Stage {
    path: PathBuf,
}

impl Drop for Stage {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn is_hex64(value: &str) -> bool {
    value.len() == 64
        && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn hex64_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Bound and digest one raw object before any disk work.
fn raw_digest(kind: RawKind, bytes: &[u8]) -> Result<String, ThemeAssetStoreError> {
    if bytes.is_empty() {
        return Err(ThemeAssetStoreError::InvalidInput);
    }
    if bytes.len() > kind.max_bytes() {
        return Err(ThemeAssetStoreError::TooLarge);
    }
    Ok(hex64_of(bytes))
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

fn require_real_dir(meta: &Metadata) -> Result<(), ThemeAssetStoreError> {
    if !meta.is_dir() || is_link_like(meta) {
        return Err(ThemeAssetStoreError::UnsafePath);
    }
    Ok(())
}

/// Open one directory below the root for reading, refusing links and non-directories.
fn guarded_dir(path: &Path) -> Result<PathBuf, ThemeAssetStoreError> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => require_real_dir(&meta).map(|()| path.to_path_buf()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            Err(ThemeAssetStoreError::Unavailable)
        }
        Err(_) => Err(ThemeAssetStoreError::Io),
    }
}

fn sync_dir(path: &Path) {
    // shortcut: ignored directory-sync failure, same house pattern as the theme catalog.
    if let Ok(dir) = File::open(path) {
        let _ = dir.sync_all();
    }
}

fn write_new_synced(path: &Path, bytes: &[u8]) -> Result<(), ThemeAssetStoreError> {
    // create_new refuses an existing path, including a pre-existing symlink at that name.
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|_| ThemeAssetStoreError::Io)?;
    file.write_all(bytes).map_err(|_| ThemeAssetStoreError::Io)?;
    file.sync_all().map_err(|_| ThemeAssetStoreError::Io)
}

/// Bounded read of a regular file, never following a link at the final name.
fn read_verified(
    path: &Path,
    max_bytes: usize,
    expected_digest: &str,
) -> Result<Vec<u8>, ThemeAssetStoreError> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(ThemeAssetStoreError::Unavailable)
        }
        Err(_) => return Err(ThemeAssetStoreError::Io),
    };
    if is_link_like(&meta) || !meta.is_file() {
        return Err(ThemeAssetStoreError::UnsafePath);
    }
    if meta.len() > max_bytes as u64 {
        return Err(ThemeAssetStoreError::Corrupt);
    }
    let file = File::open(path).map_err(|_| ThemeAssetStoreError::Unavailable)?;
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    file.take(max_bytes as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| ThemeAssetStoreError::Io)?;
    if bytes.len() > max_bytes || hex64_of(&bytes) != expected_digest {
        return Err(ThemeAssetStoreError::Corrupt);
    }
    Ok(bytes)
}

/// Publish a staged file at an immutable digest name without ever overwriting existing bytes.
fn publish_file_immutable(
    staged: &Path,
    destination: &Path,
    expected_len: usize,
    expected_digest: &str,
) -> Result<(), ThemeAssetStoreError> {
    match std::fs::hard_link(staged, destination) {
        Ok(()) => return Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            return verify_exact_file(destination, expected_len, expected_digest)
        }
        Err(_) => Err(ThemeAssetStoreError::Io),
    }
}

/// Publish the complete prepared generation with one same-parent directory rename.
fn publish_generation(
    staged: &Path,
    destination: &Path,
    prepared: &PreparedThemeArchive,
) -> Result<(), ThemeAssetStoreError> {
    if std::fs::symlink_metadata(destination).is_ok() {
        return verify_generation(destination, prepared);
    }
    match std::fs::rename(staged, destination) {
        Ok(()) => Ok(()),
        Err(_) => {
            // A concurrent publisher may have won the name; only exact bytes may be reused.
            verify_generation(destination, prepared)
        }
    }
}

fn verify_generation(
    directory: &Path,
    prepared: &PreparedThemeArchive,
) -> Result<(), ThemeAssetStoreError> {
    guarded_dir(directory)?;
    verify_exact_file(
        &directory.join("descriptor.json"),
        prepared.descriptor_bytes.len(),
        &prepared.descriptor_digest,
    )?;
    let mut expected: HashMap<String, usize> = HashMap::with_capacity(prepared.assets.len());
    for asset in &prepared.assets {
        let name = hex64_of(&asset.bytes);
        if expected.insert(name, asset.bytes.len()).is_some_and(|length| length != asset.bytes.len()) {
            return Err(ThemeAssetStoreError::InvalidInput);
        }
    }
    for (name, len) in &expected {
        verify_exact_file(&directory.join(name), *len, name)?;
    }
    // No unexpected entries: a generation is exactly its descriptor and its asset digests.
    let entries = std::fs::read_dir(directory).map_err(|_| ThemeAssetStoreError::Io)?;
    let mut seen = 0usize;
    for entry in entries {
        entry.map_err(|_| ThemeAssetStoreError::Io)?;
        seen += 1;
        if seen > expected.len() + 1 {
            return Err(ThemeAssetStoreError::Corrupt);
        }
    }
    Ok(())
}

fn verify_exact_file(
    path: &Path,
    expected_len: usize,
    expected_digest: &str,
) -> Result<(), ThemeAssetStoreError> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) if !is_link_like(&meta) && meta.is_file() => {
            if meta.len() != expected_len as u64 {
                return Err(ThemeAssetStoreError::Corrupt);
            }
        }
        Ok(_) => return Err(ThemeAssetStoreError::UnsafePath),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Err(ThemeAssetStoreError::Corrupt)
        }
        Err(_) => return Err(ThemeAssetStoreError::Io),
    }
    read_verified(path, expected_len.max(1), expected_digest).map(|_| ())
}

fn declared_mime(kind: AssetKind) -> &'static str {
    match kind {
        AssetKind::Ttf => "font/ttf",
        AssetKind::Otf => "font/otf",
        AssetKind::Png | AssetKind::Jpeg | AssetKind::Webp => "image/png",
    }
}

fn mime_from_descriptor(mime: &str) -> Option<&'static str> {
    match mime {
        "image/png" => Some("image/png"),
        "font/ttf" => Some("font/ttf"),
        "font/otf" => Some("font/otf"),
        _ => None,
    }
}

/// Boundary check: original bytes and the prepared result must describe the same archive.
fn validate_pair(
    original: &[u8],
    prepared: &PreparedThemeArchive,
) -> Result<(), ThemeAssetStoreError> {
    if original.is_empty() {
        return Err(ThemeAssetStoreError::InvalidInput);
    }
    if original.len() > MAX_ARCHIVE_BYTES {
        return Err(ThemeAssetStoreError::TooLarge);
    }
    let descriptor = &prepared.descriptor;
    if descriptor.schema != 1
        || descriptor.validator_version != VALIDATOR_VERSION
        || !is_hex64(&descriptor.reference.digest)
        || !is_hex64(&prepared.descriptor_digest)
        || descriptor.reference.id != descriptor.package.id
        || descriptor.reference.version != descriptor.package.version
    {
        return Err(ThemeAssetStoreError::InvalidInput);
    }
    // The reference digest is the whole original ZIP, never a normalized or descriptor digest.
    if hex64_of(original) != descriptor.reference.digest {
        return Err(ThemeAssetStoreError::InvalidInput);
    }
    let inspected = inspect_asset_theme_archive(original).map_err(|_| ThemeAssetStoreError::InvalidInput)?;
    if inspected.digest != descriptor.reference.digest
        || inspected.package != descriptor.package
        || inspected.presentation != descriptor.presentation
        || inspected.stylesheet.css != descriptor.css
        || inspected.license_text != descriptor.license_text
    {
        return Err(ThemeAssetStoreError::InvalidInput);
    }

    if descriptor.assets.len() != inspected.assets.len()
        || prepared.assets.len() != descriptor.assets.len()
        || descriptor.assets.len() > MAX_ASSETS
    {
        return Err(ThemeAssetStoreError::InvalidInput);
    }

    let mut key_by_path: HashMap<&str, String> = HashMap::with_capacity(inspected.assets.len());
    let mut digest_mime: HashMap<String, &'static str> = HashMap::with_capacity(inspected.assets.len());
    let mut total_bytes = 0usize;
    let mut total_pixels = 0u64;
    for (index, ((declared, row), asset)) in inspected
        .assets
        .iter()
        .zip(&descriptor.assets)
        .zip(&prepared.assets)
        .enumerate()
    {
        let key = format!("a{index}");
        let mime = declared_mime(declared.kind);
        if row.key != key || asset.key != key || row.kind != kind_name(declared.kind) || row.mime != mime
            || row.license != declared.license
        {
            return Err(ThemeAssetStoreError::InvalidInput);
        }
        if asset.bytes.is_empty() || row.bytes != asset.bytes.len() || row.bytes > MAX_TOTAL_ASSET_BYTES {
            return Err(ThemeAssetStoreError::InvalidInput);
        }
        let digest = hex64_of(&asset.bytes);
        if row.digest != digest {
            return Err(ThemeAssetStoreError::InvalidInput);
        }
        if let Some(previous) = digest_mime.insert(digest.clone(), mime) {
            // One digest file serves both rows only when they mean the same delivered type.
            if previous != mime {
                return Err(ThemeAssetStoreError::InvalidInput);
            }
        }
        match declared.kind {
            AssetKind::Ttf | AssetKind::Otf => {
                if row.width.is_some() || row.height.is_some() || row.bytes > MAX_FONT_OUTPUT_BYTES {
                    return Err(ThemeAssetStoreError::InvalidInput);
                }
            }
            AssetKind::Png | AssetKind::Jpeg | AssetKind::Webp => {
                let (Some(width), Some(height)) = (row.width, row.height) else {
                    return Err(ThemeAssetStoreError::InvalidInput);
                };
                if width == 0
                    || height == 0
                    || width > MAX_DIMENSION
                    || height > MAX_DIMENSION
                    || u64::from(width) * u64::from(height) > MAX_PIXELS
                    || row.bytes > MAX_IMAGE_OUTPUT_BYTES
                {
                    return Err(ThemeAssetStoreError::InvalidInput);
                }
                total_pixels = total_pixels.checked_add(u64::from(width) * u64::from(height))
                    .ok_or(ThemeAssetStoreError::TooLarge)?;
                if total_pixels > 8_388_608 {
                    return Err(ThemeAssetStoreError::TooLarge);
                }
            }
        }
        total_bytes = total_bytes.checked_add(row.bytes).ok_or(ThemeAssetStoreError::TooLarge)?;
        if total_bytes > MAX_TOTAL_ASSET_BYTES {
            return Err(ThemeAssetStoreError::TooLarge);
        }
        key_by_path.insert(declared.path.as_str(), key);
    }

    if inspected.stylesheet.urls.len() != descriptor.urls.len() {
        return Err(ThemeAssetStoreError::InvalidInput);
    }
    for (url, binding) in inspected.stylesheet.urls.iter().zip(&descriptor.urls) {
        if binding.placeholder != url.placeholder
            || key_by_path.get(url.path.as_str()) != Some(&binding.asset_key)
        {
            return Err(ThemeAssetStoreError::InvalidInput);
        }
    }

    let canonical = serde_json::to_vec(descriptor).map_err(|_| ThemeAssetStoreError::InvalidInput)?;
    if canonical != prepared.descriptor_bytes {
        return Err(ThemeAssetStoreError::InvalidInput);
    }
    if canonical.len() > MAX_DESCRIPTOR_BYTES {
        return Err(ThemeAssetStoreError::TooLarge);
    }
    if hex64_of(&canonical) != prepared.descriptor_digest {
        return Err(ThemeAssetStoreError::InvalidInput);
    }
    Ok(())
}

fn kind_name(kind: AssetKind) -> &'static str {
    match kind {
        AssetKind::Ttf | AssetKind::Otf => "font",
        AssetKind::Png | AssetKind::Jpeg | AssetKind::Webp => "image",
    }
}

/// Find the verified descriptor row for one asset digest and return its MIME and byte length.
fn descriptor_asset(
    descriptor_bytes: &[u8],
    asset_digest: &str,
) -> Result<(&'static str, usize), ThemeAssetStoreError> {
    let value: Value = serde_json::from_slice(descriptor_bytes).map_err(|_| ThemeAssetStoreError::Corrupt)?;
    if value.get("schema").and_then(Value::as_u64) != Some(1)
        || value.get("validatorVersion").and_then(Value::as_str) != Some(VALIDATOR_VERSION)
    {
        return Err(ThemeAssetStoreError::Corrupt);
    }
    let rows = value.get("assets").and_then(Value::as_array).ok_or(ThemeAssetStoreError::Corrupt)?;
    for row in rows {
        if row.get("digest").and_then(Value::as_str) != Some(asset_digest) {
            continue;
        }
        let mime = row.get("mime").and_then(Value::as_str).and_then(mime_from_descriptor)
            .ok_or(ThemeAssetStoreError::Corrupt)?;
        let bytes = row.get("bytes").and_then(Value::as_u64).ok_or(ThemeAssetStoreError::Corrupt)?;
        let bytes = usize::try_from(bytes).map_err(|_| ThemeAssetStoreError::Corrupt)?;
        if bytes == 0 {
            return Err(ThemeAssetStoreError::Corrupt);
        }
        return Ok((mime, bytes));
    }
    Err(ThemeAssetStoreError::Unavailable)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::theme_asset_prepare::{
        PreparedThemeAsset, PreparedThemeAssetDescriptor, PreparedThemeUrl,
    };
    use zdeck_schema::theme_package::CustomThemeReference;

    const ORIGINAL: &[u8] = include_bytes!("../tests/fixtures/theme-assets/minimal.zip");

    fn prepared_from(original: &[u8]) -> PreparedThemeArchive {
        let inspected = inspect_asset_theme_archive(original).expect("fixture archive");
        let mut keys: HashMap<String, String> = HashMap::new();
        let mut rows = Vec::new();
        let mut assets = Vec::new();
        for (index, declared) in inspected.assets.iter().enumerate() {
            let key = format!("a{index}");
            // Test-only "normalization": the fixture asset is already a prepared 2x2 PNG.
            let bytes = declared.bytes.clone();
            let mime = declared_mime(declared.kind);
            rows.push(PreparedThemeAssetDescriptor {
                key: key.clone(),
                kind: kind_name(declared.kind),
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
            let path = std::env::temp_dir().join(format!("zdeck-asset-store-{name}-{id}"));
            Self(path)
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn stage_dirs(root: &Path) -> Vec<String> {
        std::fs::read_dir(root)
            .map(|entries| {
                entries
                    .filter_map(|entry| entry.ok())
                    .map(|entry| entry.file_name().to_string_lossy().into_owned())
                    .filter(|name| name.starts_with(STAGE_PREFIX))
                    .collect()
            })
            .unwrap_or_default()
    }

    #[test]
    fn identical_assets_share_objects_but_still_count_toward_pixel_budget() {
        let original = include_bytes!("../tests/fixtures/theme-assets/duplicate-assets.zip");
        let root = TempRoot::new("duplicate-assets");
        let mut prepared = prepared_from(original);
        let store = ThemeAssetObjects::new(root.0.clone());
        store.publish(original, &prepared).unwrap();
        store.publish(original, &prepared).unwrap();
        for row in &prepared.descriptor.assets {
            assert_eq!(store.read_asset(&prepared.descriptor.reference.digest,
                &prepared.descriptor_digest, &row.digest).unwrap().bytes, prepared.assets[0].bytes);
        }
        for row in &mut prepared.descriptor.assets {
            row.width = Some(4096);
            row.height = Some(1024);
        }
        prepared.descriptor_bytes = serde_json::to_vec(&prepared.descriptor).unwrap();
        prepared.descriptor_digest = hex64_of(&prepared.descriptor_bytes);
        assert_eq!(store.publish(original, &prepared), Err(ThemeAssetStoreError::TooLarge));
    }

    #[test]
    fn publish_roundtrips_and_survives_a_fresh_store_instance() {
        let root = TempRoot::new("roundtrip");
        let prepared = prepared_from(ORIGINAL);
        let store = ThemeAssetObjects::new(root.0.clone());
        store.publish(ORIGINAL, &prepared).unwrap();

        let reopened = ThemeAssetObjects::new(root.0.clone());
        let reference = &prepared.descriptor.reference.digest;
        assert_eq!(reopened.read_original(reference).unwrap(), ORIGINAL);
        assert_eq!(
            reopened.read_descriptor(reference, &prepared.descriptor_digest).unwrap(),
            prepared.descriptor_bytes
        );
        let asset_digest = &prepared.descriptor.assets[0].digest;
        let asset = reopened.read_asset(reference, &prepared.descriptor_digest, asset_digest).unwrap();
        assert_eq!(asset.bytes, prepared.assets[0].bytes);
        assert_eq!(asset.mime, "image/png");
        assert!(stage_dirs(&root.0).is_empty());

        // Idempotent republication neither rewrites nor duplicates the objects.
        store.publish(ORIGINAL, &prepared).unwrap();
        assert!(stage_dirs(&root.0).is_empty());
        assert_eq!(reopened.read_original(reference).unwrap(), ORIGINAL);
    }

    #[test]
    fn prepared_from_another_source_is_refused() {
        let root = TempRoot::new("cross-source");
        let prepared = prepared_from(ORIGINAL);
        let mut other = ORIGINAL.to_vec();
        other.push(0);
        let store = ThemeAssetObjects::new(root.0.clone());
        assert_eq!(store.publish(&other, &prepared), Err(ThemeAssetStoreError::InvalidInput));
        assert!(!root.0.join("raw").exists());

        // A forged prepared result whose manifest metadata drifted is also refused.
        let mut forged = prepared_from(ORIGINAL);
        forged.descriptor.package.name.push_str(" (other)");
        let bytes = serde_json::to_vec(&forged.descriptor).unwrap();
        forged.descriptor_bytes = bytes.clone();
        forged.descriptor_digest = hex64_of(&bytes);
        assert_eq!(store.publish(ORIGINAL, &forged), Err(ThemeAssetStoreError::InvalidInput));

        // Same for a CSS-binding or asset-byte substitution.
        let mut forged = prepared_from(ORIGINAL);
        forged.descriptor.css = ".deck { color: blue; }".into();
        let bytes = serde_json::to_vec(&forged.descriptor).unwrap();
        forged.descriptor_bytes = bytes.clone();
        forged.descriptor_digest = hex64_of(&bytes);
        assert_eq!(store.publish(ORIGINAL, &forged), Err(ThemeAssetStoreError::InvalidInput));

        let mut forged = prepared_from(ORIGINAL);
        forged.assets[0].bytes.push(0);
        let bytes = serde_json::to_vec(&forged.descriptor).unwrap();
        forged.descriptor_bytes = bytes.clone();
        forged.descriptor_digest = hex64_of(&bytes);
        assert_eq!(store.publish(ORIGINAL, &forged), Err(ThemeAssetStoreError::InvalidInput));
        assert!(!root.0.join("prepared").exists());
    }

    #[test]
    fn noncanonical_descriptor_bytes_are_refused() {
        let root = TempRoot::new("canonical");
        let store = ThemeAssetObjects::new(root.0.clone());
        let mut prepared = prepared_from(ORIGINAL);
        prepared.descriptor_bytes.push(b'\n');
        assert_eq!(store.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::InvalidInput));

        let mut prepared = prepared_from(ORIGINAL);
        prepared.descriptor_digest = "00".repeat(32);
        assert_eq!(store.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::InvalidInput));
    }

    #[test]
    fn corrupt_destination_is_reported_and_preserved() {
        let root = TempRoot::new("corrupt-destination");
        let prepared = prepared_from(ORIGINAL);
        let store = ThemeAssetObjects::new(root.0.clone());
        store.publish(ORIGINAL, &prepared).unwrap();

        let raw = root.0.join("raw").join(format!("{}.zip", prepared.descriptor.reference.digest));
        let mut bytes = std::fs::read(&raw).unwrap();
        bytes[0] ^= 0xff;
        std::fs::write(&raw, &bytes).unwrap();

        assert_eq!(store.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::Corrupt));
        assert_eq!(std::fs::read(&raw).unwrap(), bytes, "bad existing bytes must not be replaced");
        assert_eq!(
            store.read_original(&prepared.descriptor.reference.digest),
            Err(ThemeAssetStoreError::Corrupt)
        );
        assert!(stage_dirs(&root.0).is_empty());
    }

    #[test]
    fn mid_write_failure_leaves_no_stage_and_no_partial_objects() {
        let root = TempRoot::new("torn-write");
        let prepared = prepared_from(ORIGINAL);
        let store = ThemeAssetObjects::new(root.0.clone());
        store.fail_after_writes(2);
        assert_eq!(store.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::Io));
        assert!(stage_dirs(&root.0).is_empty());
        assert!(!root.0.join("raw").read_dir().map(|mut d| d.next().is_some()).unwrap_or(false));
        assert_eq!(
            store.read_original(&prepared.descriptor.reference.digest),
            Err(ThemeAssetStoreError::Unavailable)
        );

        // Healthy objects from an earlier publication survive a later failed attempt.
        store.publish(ORIGINAL, &prepared).unwrap();
        store.fail_after_writes(1);
        assert_eq!(store.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::Io));
        assert_eq!(store.read_original(&prepared.descriptor.reference.digest).unwrap(), ORIGINAL);
        assert!(stage_dirs(&root.0).is_empty());
    }

    #[test]
    fn tampered_asset_object_and_wrong_digests_are_refused() {
        let root = TempRoot::new("tamper");
        let prepared = prepared_from(ORIGINAL);
        let store = ThemeAssetObjects::new(root.0.clone());
        store.publish(ORIGINAL, &prepared).unwrap();
        let reference = &prepared.descriptor.reference.digest;
        let descriptor_digest = &prepared.descriptor_digest;
        let asset_digest = &prepared.descriptor.assets[0].digest;

        let generation = root
            .0
            .join("prepared")
            .join(reference)
            .join(format!("{VALIDATOR_VERSION}.{descriptor_digest}"));
        let object = generation.join(asset_digest);
        let mut bytes = std::fs::read(&object).unwrap();
        bytes[0] ^= 1;
        std::fs::write(&object, &bytes).unwrap();
        assert_eq!(
            store.read_asset(reference, descriptor_digest, asset_digest),
            Err(ThemeAssetStoreError::Corrupt)
        );

        assert_eq!(
            store.read_asset(reference, descriptor_digest, &"11".repeat(32)),
            Err(ThemeAssetStoreError::Unavailable)
        );
        assert_eq!(
            store.read_descriptor(reference, &"22".repeat(32)),
            Err(ThemeAssetStoreError::Unavailable)
        );
        assert_eq!(
            store.read_original("../../etc/passwd"),
            Err(ThemeAssetStoreError::InvalidInput)
        );
        assert_eq!(
            store.read_original(&"ab".repeat(32)),
            Err(ThemeAssetStoreError::Unavailable)
        );
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_roots_parents_and_destinations_are_refused() {
        use std::os::unix::fs::symlink;

        let root = TempRoot::new("symlink");
        std::fs::create_dir_all(&root.0).unwrap();
        let outside = TempRoot::new("symlink-outside");
        std::fs::create_dir_all(&outside.0).unwrap();
        let prepared = prepared_from(ORIGINAL);

        // A symlinked prepared/ parent must not be written through or outside the root.
        symlink(&outside.0, root.0.join("prepared")).unwrap();
        let store = ThemeAssetObjects::new(root.0.clone());
        assert_eq!(store.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::UnsafePath));
        assert!(std::fs::read_dir(&outside.0).unwrap().next().is_none());
        std::fs::remove_file(root.0.join("prepared")).unwrap();

        // The root itself may not be a symlink.
        let link_root = TempRoot::new("symlink-root");
        symlink(&root.0, &link_root.0).unwrap();
        let linked = ThemeAssetObjects::new(link_root.0.clone());
        assert_eq!(linked.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::UnsafePath));
        assert_eq!(linked.read_original(&prepared.descriptor.reference.digest), Err(ThemeAssetStoreError::UnsafePath));
        assert_eq!(linked.read_descriptor(&prepared.descriptor.reference.digest, &prepared.descriptor_digest), Err(ThemeAssetStoreError::UnsafePath));

        // A symlink sitting at the final raw name is not followed or replaced.
        std::fs::create_dir_all(root.0.join("raw")).unwrap();
        let target = outside.0.join("victim.zip");
        std::fs::write(&target, b"keep").unwrap();
        let digest = &prepared.descriptor.reference.digest;
        symlink(&target, root.0.join("raw").join(format!("{digest}.zip"))).unwrap();
        assert_eq!(store.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::UnsafePath));
        assert_eq!(std::fs::read(&target).unwrap(), b"keep");
        assert_eq!(std::fs::read_link(root.0.join("raw").join(format!("{digest}.zip"))).unwrap(), target);
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_read_parents_are_refused_even_with_valid_objects() {
        use std::os::unix::fs::symlink;
        let root = TempRoot::new("read-parents");
        let prepared = prepared_from(ORIGINAL);
        let store = ThemeAssetObjects::new(root.0.clone());
        store.publish(ORIGINAL, &prepared).unwrap();
        for name in ["raw", "prepared"] {
            let original = root.0.join(name);
            let moved = root.0.join(format!("{name}-moved"));
            std::fs::rename(&original, &moved).unwrap();
            symlink(&moved, &original).unwrap();
            let result = if name == "raw" {
                store.read_original(&prepared.descriptor.reference.digest)
            } else {
                store.read_descriptor(&prepared.descriptor.reference.digest, &prepared.descriptor_digest)
            };
            assert_eq!(result, Err(ThemeAssetStoreError::UnsafePath));
            std::fs::remove_file(original).unwrap();
        }
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_generation_directory_is_refused() {
        use std::os::unix::fs::symlink;

        let root = TempRoot::new("symlink-generation");
        let outside = TempRoot::new("symlink-generation-outside");
        std::fs::create_dir_all(&outside.0).unwrap();
        let prepared = prepared_from(ORIGINAL);
        let store = ThemeAssetObjects::new(root.0.clone());
        store.publish(ORIGINAL, &prepared).unwrap();

        let source = root.0.join("prepared").join(&prepared.descriptor.reference.digest);
        let generation = source.join(format!("{VALIDATOR_VERSION}.{}", prepared.descriptor_digest));
        std::fs::remove_dir_all(&generation).unwrap();
        symlink(&outside.0, &generation).unwrap();
        assert_eq!(
            store.read_descriptor(&prepared.descriptor.reference.digest, &prepared.descriptor_digest),
            Err(ThemeAssetStoreError::UnsafePath)
        );
        assert_eq!(store.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::UnsafePath));
        assert!(std::fs::read_dir(&outside.0).unwrap().next().is_none());
    }

    #[cfg(windows)]
    #[test]
    fn junctioned_parents_are_refused_or_reported_unsupported() {
        let root = TempRoot::new("junction");
        std::fs::create_dir_all(&root.0).unwrap();
        let outside = TempRoot::new("junction-outside");
        std::fs::create_dir_all(&outside.0).unwrap();
        let junction = root.0.join("prepared");
        let status = std::process::Command::new("cmd")
            .args(["/C", "mklink", "/J"])
            .arg(&junction)
            .arg(&outside.0)
            .status();
        // Creating a junction is not always permitted in test environments; never fake a pass.
        let Ok(status) = status else {
            eprintln!("SKIP: could not invoke mklink for the junction test");
            return;
        };
        if !status.success() {
            eprintln!("SKIP: junction creation was refused by this environment");
            return;
        }
        let prepared = prepared_from(ORIGINAL);
        let store = ThemeAssetObjects::new(root.0.clone());
        assert_eq!(store.publish(ORIGINAL, &prepared), Err(ThemeAssetStoreError::UnsafePath));
        assert!(std::fs::read_dir(&outside.0).unwrap().next().is_none());
    }

    #[test]
    fn oversize_original_is_refused_before_touching_disk() {
        let root = TempRoot::new("limits");
        let prepared = prepared_from(ORIGINAL);
        let store = ThemeAssetObjects::new(root.0.clone());
        let huge = vec![0u8; MAX_ARCHIVE_BYTES + 1];
        assert_eq!(store.publish(&huge, &prepared), Err(ThemeAssetStoreError::TooLarge));
        assert!(!root.0.exists());
    }

    const TERMINAL_ZIP: &[u8] = include_bytes!("../../packages/themes/terminal.zdeck-theme.zip");

    #[test]
    fn raw_json_roundtrips_exact_bytes_and_digest_identity() {
        let root = TempRoot::new("raw-json");
        // Noncanonical whitespace must survive byte-for-byte; this layer does not reparse JSON.
        let json = b"{\n  \"schema\": 1,\n  \"id\": \"x\"\n}".to_vec();
        let store = ThemeAssetObjects::new(root.0.clone());
        let digest = store.publish_raw(RawKind::Json, &json).unwrap();
        assert_eq!(digest, hex64_of(&json));
        assert_eq!(store.publish_raw(RawKind::Json, &json).unwrap(), digest);

        let reopened = ThemeAssetObjects::new(root.0.clone());
        assert_eq!(reopened.read_raw(RawKind::Json, &digest).unwrap(), json);
        assert_eq!(reopened.read_raw(RawKind::Zip, &digest), Err(ThemeAssetStoreError::Unavailable));
        assert_eq!(reopened.read_raw(RawKind::Json, "../../etc/passwd"), Err(ThemeAssetStoreError::InvalidInput));
        assert_eq!(reopened.read_raw(RawKind::Json, &"ab".repeat(32)), Err(ThemeAssetStoreError::Unavailable));
        assert!(root.0.join("raw").join(format!("{digest}.json")).is_file());
        assert!(stage_dirs(&root.0).is_empty());
    }

    #[test]
    fn raw_bounds_are_enforced_before_touching_disk() {
        let root = TempRoot::new("raw-bounds");
        let store = ThemeAssetObjects::new(root.0.clone());
        assert_eq!(store.publish_raw(RawKind::Json, b""), Err(ThemeAssetStoreError::InvalidInput));
        assert_eq!(store.publish_raw(RawKind::Zip, b""), Err(ThemeAssetStoreError::InvalidInput));
        let oversized = vec![b' '; MAX_THEME_PACKAGE_BYTES + 1];
        assert_eq!(store.publish_raw(RawKind::Json, &oversized), Err(ThemeAssetStoreError::TooLarge));
        assert!(!root.0.exists());
    }

    #[test]
    fn corrupt_raw_object_is_reported_and_preserved() {
        let root = TempRoot::new("raw-corrupt");
        let bytes = b"{\"a\":1}".to_vec();
        let store = ThemeAssetObjects::new(root.0.clone());
        let digest = store.publish_raw(RawKind::Json, &bytes).unwrap();
        let path = root.0.join("raw").join(format!("{digest}.json"));
        let mut corrupt = bytes.clone();
        corrupt[0] ^= 0xff;
        std::fs::write(&path, &corrupt).unwrap();

        assert_eq!(store.publish_raw(RawKind::Json, &bytes), Err(ThemeAssetStoreError::Corrupt));
        assert_eq!(std::fs::read(&path).unwrap(), corrupt, "bad existing bytes must not be replaced");
        assert_eq!(store.read_raw(RawKind::Json, &digest), Err(ThemeAssetStoreError::Corrupt));
        assert!(stage_dirs(&root.0).is_empty());
    }

    #[test]
    fn raw_write_failure_leaves_no_stage_or_partial_object() {
        let root = TempRoot::new("raw-torn");
        let store = ThemeAssetObjects::new(root.0.clone());
        store.fail_after_writes(1);
        assert_eq!(store.publish_raw(RawKind::Json, b"{}"), Err(ThemeAssetStoreError::Io));
        assert!(stage_dirs(&root.0).is_empty());
        assert!(!root.0.join("raw").read_dir().map(|mut dir| dir.next().is_some()).unwrap_or(false));
    }

    #[test]
    fn raw_zip_roundtrips_exact_bytes_without_reencoding() {
        let root = TempRoot::new("raw-zip");
        let store = ThemeAssetObjects::new(root.0.clone());
        let digest = store.publish_raw(RawKind::Zip, TERMINAL_ZIP).unwrap();
        assert_eq!(digest, hex64_of(TERMINAL_ZIP));
        assert_eq!(store.publish_raw(RawKind::Zip, TERMINAL_ZIP).unwrap(), digest);
        assert_eq!(ThemeAssetObjects::new(root.0.clone()).read_raw(RawKind::Zip, &digest).unwrap(), TERMINAL_ZIP);
        assert_eq!(store.read_raw(RawKind::Json, &digest), Err(ThemeAssetStoreError::Unavailable));
        assert!(root.0.join("raw").join(format!("{digest}.zip")).is_file());
    }

    #[cfg(unix)]
    #[test]
    fn symlinked_raw_parent_is_refused_for_raw_publication() {
        use std::os::unix::fs::symlink;

        let root = TempRoot::new("raw-symlink");
        std::fs::create_dir_all(&root.0).unwrap();
        let outside = TempRoot::new("raw-symlink-outside");
        std::fs::create_dir_all(&outside.0).unwrap();
        symlink(&outside.0, root.0.join("raw")).unwrap();
        let store = ThemeAssetObjects::new(root.0.clone());
        assert_eq!(store.publish_raw(RawKind::Json, b"{}"), Err(ThemeAssetStoreError::UnsafePath));
        assert_eq!(store.read_raw(RawKind::Json, &hex64_of(b"{}")), Err(ThemeAssetStoreError::UnsafePath));
        assert!(std::fs::read_dir(&outside.0).unwrap().next().is_none());
    }
}
