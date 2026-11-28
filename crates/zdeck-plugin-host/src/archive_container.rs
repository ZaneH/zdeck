//! Strict ZIP container preflight shared by local package installers.
//!
//! This is declared metadata only: bounded central-directory walk, header/local agreement,
//! portable names, aliases, link/encryption/compression/size checks. It never decompresses an
//! entry, so it does not validate CRC or content; every caller must still perform a bounded
//! EOF/CRC read before accepting content, and must do no extraction before this passes.
use std::collections::{BTreeMap, HashSet};
use std::io::Cursor;
use crate::plugin::{ErrorKind, Outcome, PluginError};
use zip::{read::{ArchiveOffset, Config}, CompressionMethod, ZipArchive};

const PATH_BYTES: usize = 200;
const DEPTH: usize = 16;
const RATIO: u64 = 200;
const INVALID: &str = "This archive is not a supported ZIP container. Use ordinary files under a documented root layout with no ZIP extras, links or encryption.";

/// Per-package-kind ceilings: bytes/count before index allocation, all sizes before decompression.
pub(crate) struct Limits {
    pub archive_bytes: u64,
    pub file_bytes: u64,
    pub total_bytes: u64,
    pub entries: usize,
}

pub(crate) struct Preflight<'a> {
    pub zip: ZipArchive<Cursor<&'a [u8]>>,
    pub files: usize,
    /// Case-folded path prefix to (portable spelling, directory flag), for exact-name callers.
    pub paths: BTreeMap<String, (String, bool)>,
}

fn invalid() -> PluginError {
    let mut error = PluginError::new(ErrorKind::InvalidLaunch, Outcome::NotStarted);
    error.hint = INVALID;
    error
}

/// A deliberately portable ASCII subset avoids Unicode normalization, Windows device names,
/// ADS, case aliases and trailing-dot/space ambiguities on all three supported filesystems.
pub(crate) fn portable_path(name: &str, directory: bool) -> Result<&str, PluginError> {
    let path = if directory { name.strip_suffix('/').ok_or_else(invalid)? } else { name };
    if path.is_empty() || path.len() > PATH_BYTES || path.split('/').count() > DEPTH { return Err(invalid()); }
    for part in path.split('/') {
        if part.is_empty() || part.len() > 64 || part == "." || part == ".." || part.ends_with('.')
            || !part.bytes().all(|b| b.is_ascii_alphanumeric() || b"._@+-".contains(&b)) { return Err(invalid()); }
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
            || (stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && b"123456789".contains(&stem.as_bytes()[3])) { return Err(invalid()); }
    }
    Ok(path)
}

fn u16_at(bytes: &[u8], offset: u64) -> Result<u16, PluginError> {
    let offset = usize::try_from(offset).map_err(|_| invalid())?;
    let slice = bytes.get(offset..offset.checked_add(2).ok_or_else(invalid)?).ok_or_else(invalid)?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

// This slice supports only ordinary, comment-free ZIP32. Bound and walk the central directory
// before the library allocates its index; do not trust a forged EOCD count or a ZIP64 extension.
fn bounded_zip(bytes: &[u8], entries: usize) -> Result<ZipArchive<Cursor<&[u8]>>, PluginError> {
    let end = bytes.len().checked_sub(22).ok_or_else(invalid)?;
    if bytes.get(end..end + 4) != Some(b"PK\x05\x06") || bytes[end + 4..end + 8] != [0; 4]
        || u16_at(bytes, (end + 20) as u64)? != 0 { return Err(invalid()); }
    let count = u16_at(bytes, (end + 10) as u64)? as usize;
    if count == 0 || count > entries || u16_at(bytes, (end + 8) as u64)? as usize != count { return Err(invalid()); }
    let size = u32::from_le_bytes(bytes[end + 12..end + 16].try_into().unwrap()) as usize;
    let start = u32::from_le_bytes(bytes[end + 16..end + 20].try_into().unwrap()) as usize;
    if start.checked_add(size) != Some(end) { return Err(invalid()); }
    let mut cursor = start;
    for _ in 0..count {
        if bytes.get(cursor..cursor.checked_add(46).ok_or_else(invalid)?).is_none()
            || bytes.get(cursor..cursor + 4) != Some(b"PK\x01\x02") { return Err(invalid()); }
        let name = u16_at(bytes, (cursor + 28) as u64)? as usize;
        let extra = u16_at(bytes, (cursor + 30) as u64)?;
        let comment = u16_at(bytes, (cursor + 32) as u64)?;
        if name > PATH_BYTES + 1 || extra != 0 || comment != 0 || u16_at(bytes, (cursor + 34) as u64)? != 0 { return Err(invalid()); }
        cursor = cursor.checked_add(46 + name).ok_or_else(invalid)?;
        if cursor > end { return Err(invalid()); }
    }
    if cursor != end { return Err(invalid()); }
    let archive = ZipArchive::with_config(Config { archive_offset: ArchiveOffset::Known(0) }, Cursor::new(bytes)).map_err(|_| invalid())?;
    if archive.len() != count { return Err(invalid()); }
    Ok(archive)
}

/// Validates the archive's declared structure and metadata. No entry is decompressed, no CRC is
/// checked and nothing is written to disk, so the caller's own EOF/CRC read stays mandatory.
pub(crate) fn preflight(bytes: &[u8], limits: Limits) -> Result<Preflight<'_>, PluginError> {
    if bytes.len() as u64 > limits.archive_bytes { return Err(invalid()); }
    let mut zip = bounded_zip(bytes, limits.entries)?;
    // This also rejects exact duplicate names, overlapping entries, hidden local headers and
    // disagreement between local headers and the central directory (ZIP cloaking).
    zip.validate_header_consistency().map_err(|_| invalid())?;
    let mut seen = HashSet::new();
    let mut paths: BTreeMap<String, (String, bool)> = BTreeMap::new();
    let mut total = 0u64;
    let mut files = 0usize;
    for index in 0..zip.len() {
        let entry = zip.by_index(index).map_err(|_| invalid())?;
        let name = std::str::from_utf8(entry.name_raw()).map_err(|_| invalid())?;
        if entry.name().map_err(|_| invalid())?.as_ref() != name { return Err(invalid()); }
        let directory = entry.is_dir();
        let path = portable_path(name, directory)?;
        if !seen.insert(path.to_ascii_lowercase()) { return Err(invalid()); }
        let mode = entry.unix_mode().unwrap_or(0) & 0o170000;
        if entry.encrypted() || ![CompressionMethod::Stored, CompressionMethod::Deflated].contains(&entry.compression())
            || (mode != 0 && mode != if directory { 0o040000 } else { 0o100000 })
            || entry.is_symlink() || entry.size() > limits.file_bytes
            || entry.size() > entry.compressed_size().saturating_mul(RATIO)
            || (directory && entry.size() != 0)
            // No extra fields means no hard-link extensions, alternate names, reparse data or
            // vendor-specific extraction behavior. We never restore archive permissions either.
            || u16_at(bytes, entry.header_start().checked_add(28).ok_or_else(invalid)?)? != 0
            || u16_at(bytes, entry.central_header_start().checked_add(30).ok_or_else(invalid)?)? != 0 { return Err(invalid()); }
        total = total.checked_add(entry.size()).ok_or_else(invalid)?;
        if total > limits.total_bytes { return Err(invalid()); }
        if !directory { files += 1; }
        let parts: Vec<_> = path.split('/').collect();
        for index in 1..=parts.len() {
            let prefix = parts[..index].join("/");
            let is_dir = index < parts.len() || directory;
            let key = prefix.to_ascii_lowercase();
            if let Some((prior, prior_dir)) = paths.get(&key) {
                if prior != &prefix || *prior_dir != is_dir { return Err(invalid()); }
            } else { paths.insert(key, (prefix, is_dir)); }
        }
    }
    Ok(Preflight { zip, files, paths })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn strict(archive_bytes: u64, file_bytes: u64, total_bytes: u64, entries: usize) -> Limits {
        Limits { archive_bytes, file_bytes, total_bytes, entries }
    }

    fn zip_entries(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for (name, bytes) in entries {
            zip.start_file(*name, options).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn limits_are_enforced_from_declared_metadata_only() {
        let bytes = zip_entries(&[("a.txt", b"12345"), ("b.txt", b"12345")]);
        let generous = || strict(bytes.len() as u64, 5, 10, 2);
        let pre = preflight(&bytes, generous()).unwrap();
        assert_eq!(pre.files, 2);
        assert_eq!(pre.paths["a.txt"], ("a.txt".to_string(), false));

        // Shrinking any single cap below the declared metadata rejects the same archive.
        assert!(preflight(&bytes, strict(bytes.len() as u64 - 1, 5, 10, 2)).is_err());
        assert!(preflight(&bytes, strict(bytes.len() as u64, 4, 10, 2)).is_err());
        assert!(preflight(&bytes, strict(bytes.len() as u64, 5, 9, 2)).is_err());
        assert!(preflight(&bytes, strict(bytes.len() as u64, 5, 10, 1)).is_err());
    }
}
