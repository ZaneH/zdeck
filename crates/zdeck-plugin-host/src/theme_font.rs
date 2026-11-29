//! Bounded preparation of a theme font through the OpenType Sanitizer.
//!
//! This boundary accepts only standalone SFNT data whose exact flavor matches the caller's
//! declared kind: `00 01 00 00` for TrueType and `OTTO` for OpenType. WOFF, WOFF2, font
//! collections and every other container are rejected here, before the sanitizer is reached.
//! The bytes returned are the sanitizer's rewritten output; the original encoded bytes are never
//! returned or used as a fallback, and a failed rewrite discards all partial output.
//!
//! **Not yet wired to hostile archive imports.** Nothing in the host accepts untrusted theme
//! fonts through this module yet, and OTS runs in-process. The bounded sink below caps written
//! output length and seek positions only; it does **not** bound OTS's own intermediate
//! allocations, which use its internal 300/150 MiB constants. Enabling hostile imports still
//! requires a separately verified crash, timeout and resource boundary (see the theme asset
//! research report and `vendor/fontsan/ZDECK.md`).
use std::io::{self, Seek, SeekFrom, Write};

/// Fixed limit for the encoded font handed to the sanitizer.
pub const MAX_ENCODED_BYTES: usize = 2 * 1024 * 1024;
/// Fixed limit for sanitized SFNT output.
pub const MAX_OUTPUT_BYTES: usize = 4 * 1024 * 1024;

const TRUE_TYPE: [u8; 4] = [0x00, 0x01, 0x00, 0x00];
const OPEN_TYPE: [u8; 4] = *b"OTTO";

/// The standalone SFNT flavor a caller declares for the encoded bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeFontKind {
    TrueType,
    OpenType,
}

impl ThemeFontKind {
    fn magic(self) -> [u8; 4] {
        match self {
            Self::TrueType => TRUE_TYPE,
            Self::OpenType => OPEN_TYPE,
        }
    }
}

/// Sanitizer-rewritten standalone SFNT bytes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedFont {
    pub sfnt: Vec<u8>,
    pub kind: ThemeFontKind,
}

/// Sanitized failures: no source paths, sanitizer messages or embedded font names are exposed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeFontError {
    EncodedTooLarge,
    UnsupportedFormat,
    FormatMismatch,
    InvalidFont,
    OutputTooLarge,
    AllocationFailed,
    InvalidOutput,
}

impl ThemeFontError {
    pub fn message(self) -> &'static str {
        match self {
            Self::EncodedTooLarge => "Theme font exceeds the 2 MiB encoded limit.",
            Self::UnsupportedFormat => "Theme fonts must be standalone TrueType or OpenType SFNT data.",
            Self::FormatMismatch => "Theme font content does not match its declared format.",
            Self::InvalidFont => "Theme font could not be sanitized.",
            Self::OutputTooLarge => "Prepared theme font exceeds the 4 MiB limit.",
            Self::AllocationFailed => "Theme font output memory could not be reserved.",
            Self::InvalidOutput => "Theme font sanitizer produced unusable output.",
        }
    }
}

impl std::fmt::Display for ThemeFontError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

impl std::error::Error for ThemeFontError {}

/// Sanitizes one declared standalone SFNT font and returns only the rewritten bytes.
///
/// OTS runs with its default policy: unsupported tables are dropped, never passed through.
pub fn prepare_theme_font(
    encoded: &[u8],
    declared: ThemeFontKind,
) -> Result<PreparedFont, ThemeFontError> {
    prepare_with_limit(encoded, declared, MAX_OUTPUT_BYTES)
}

fn prepare_with_limit(
    encoded: &[u8],
    declared: ThemeFontKind,
    limit: usize,
) -> Result<PreparedFont, ThemeFontError> {
    if encoded.len() > MAX_ENCODED_BYTES {
        return Err(ThemeFontError::EncodedTooLarge);
    }
    let detected = detect(encoded).ok_or(ThemeFontError::UnsupportedFormat)?;
    if detected != declared {
        return Err(ThemeFontError::FormatMismatch);
    }

    let mut sink = BoundedSink::new(limit);
    if fontsan::process_and_write(&mut sink, encoded).is_err() {
        // The sink is dropped, so any partial output is discarded with it.
        return Err(if sink.allocation_failed {
            ThemeFontError::AllocationFailed
        } else if sink.over_limit {
            ThemeFontError::OutputTooLarge
        } else {
            ThemeFontError::InvalidFont
        });
    }

    let sfnt = sink.into_inner();
    if sfnt.is_empty() || !sfnt.starts_with(&declared.magic()) {
        return Err(ThemeFontError::InvalidOutput);
    }
    Ok(PreparedFont {
        sfnt,
        kind: declared,
    })
}

fn detect(bytes: &[u8]) -> Option<ThemeFontKind> {
    if bytes.starts_with(&TRUE_TYPE) {
        Some(ThemeFontKind::TrueType)
    } else if bytes.starts_with(&OPEN_TYPE) {
        Some(ThemeFontKind::OpenType)
    } else {
        None
    }
}

/// A `Write + Seek` sink that caps output length and seek positions before storing bytes.
///
/// Positions are always within `limit`; writes reserve capacity before growth and are rejected
/// when they would cross the limit or overflow. Sparse positions are zero-filled, so a hole can
/// never extend past the limit.
struct BoundedSink {
    bytes: Vec<u8>,
    limit: usize,
    pos: usize,
    over_limit: bool,
    allocation_failed: bool,
}

impl BoundedSink {
    fn new(limit: usize) -> Self {
        Self {
            bytes: Vec::new(),
            limit,
            pos: 0,
            over_limit: false,
            allocation_failed: false,
        }
    }

    fn into_inner(self) -> Vec<u8> {
        self.bytes
    }
}

impl Write for BoundedSink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let end = match self.pos.checked_add(buf.len()) {
            Some(end) => end,
            None => {
                self.over_limit = true;
                return Err(io::Error::other("theme font output overflow"));
            }
        };
        if end > self.limit {
            self.over_limit = true;
            return Err(io::Error::other("theme font output limit exceeded"));
        }
        if end > self.bytes.len() {
            if self.bytes.try_reserve(end - self.bytes.len()).is_err() {
                self.allocation_failed = true;
                return Err(io::Error::other("theme font output allocation failed"));
            }
            self.bytes.resize(end, 0);
        }
        self.bytes[self.pos..end].copy_from_slice(buf);
        self.pos = end;
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

impl Seek for BoundedSink {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        let target: i128 = match from {
            SeekFrom::Start(position) => i128::from(position),
            SeekFrom::Current(delta) => self.pos as i128 + i128::from(delta),
            SeekFrom::End(delta) => self.bytes.len() as i128 + i128::from(delta),
        };
        if target < 0 {
            return Err(io::Error::other("theme font output seek before start"));
        }
        if target > self.limit as i128 {
            self.over_limit = true;
            return Err(io::Error::other("theme font output seek beyond limit"));
        }
        self.pos = target as usize;
        Ok(self.pos as u64)
    }
}

#[cfg(test)]
mod tests {
    //! Fixture: the repository's own `src/assets/Geist-Variable.ttf` (SIL OFL 1.1, notice in
    //! `src/assets/Geist-OFL.txt`), included relatively so this module also builds in a scratch
    //! harness. CFF/CFF2 fixtures use original geometric outlines generated by
    //! `scripts/generate-theme-font-fixtures.py`, under the repository's MIT license.
    use super::*;

    const GEIST: &[u8] = include_bytes!("../../../src/assets/Geist-Variable.ttf");

    fn table_tags(bytes: &[u8]) -> Vec<[u8; 4]> {
        let count = u16::from_be_bytes(bytes[4..6].try_into().unwrap()) as usize;
        assert!(count > 0);
        let directory = 12 + count * 16;
        let mut tags = Vec::with_capacity(count);
        for index in 0..count {
            let at = 12 + index * 16;
            let tag: [u8; 4] = bytes[at..at + 4].try_into().unwrap();
            assert!(tag.iter().all(|byte| byte.is_ascii_graphic() || *byte == b' '));
            let offset = u32::from_be_bytes(bytes[at + 8..at + 12].try_into().unwrap()) as usize;
            let length = u32::from_be_bytes(bytes[at + 12..at + 16].try_into().unwrap()) as usize;
            assert!(offset >= directory);
            assert!(offset.checked_add(length).unwrap() <= bytes.len());
            tags.push(tag);
        }
        tags
    }

    #[test]
    fn sanitizes_geist_variable_true_type() {
        let prepared = prepare_theme_font(GEIST, ThemeFontKind::TrueType).unwrap();
        assert_eq!(prepared.kind, ThemeFontKind::TrueType);
        assert!(prepared.sfnt.starts_with(&TRUE_TYPE));
        assert_ne!(prepared.sfnt, GEIST);

        let tags = table_tags(&prepared.sfnt);
        for kept in [b"fvar", b"gvar", b"HVAR", b"MVAR", b"STAT"] {
            assert!(tags.contains(kept), "missing {:?}", kept);
        }
        // OTS drops `meta` under the default policy; it is not passed through.
        assert!(!tags.contains(b"meta"));
    }

    #[test]
    fn sanitizes_original_cff_and_cff2_open_type() {
        for (source, expected) in [
            (include_bytes!("theme_font_fixtures/minimal-cff.otf").as_slice(), *b"CFF "),
            (include_bytes!("theme_font_fixtures/minimal-cff2.otf").as_slice(), *b"CFF2"),
        ] {
            let prepared = prepare_theme_font(source, ThemeFontKind::OpenType).unwrap();
            assert_eq!(prepared.kind, ThemeFontKind::OpenType);
            assert!(prepared.sfnt.starts_with(&OPEN_TYPE));
            assert!(table_tags(&prepared.sfnt).contains(&expected));
            assert_ne!(prepared.sfnt, source);
        }
    }

    #[test]
    fn rejects_compressed_and_collection_containers_before_ffi() {
        let mut containers: Vec<Vec<u8>> = vec![
            b"wOFF".to_vec(),
            b"wOF2".to_vec(),
            b"ttcf".to_vec(),
            b"true".to_vec(),
            b"typ1".to_vec(),
        ];
        for container in &mut containers {
            container.extend_from_slice(&[0u8; 60]);
        }
        for container in &containers {
            assert_eq!(
                prepare_theme_font(container, ThemeFontKind::TrueType),
                Err(ThemeFontError::UnsupportedFormat)
            );
            assert_eq!(
                prepare_theme_font(container, ThemeFontKind::OpenType),
                Err(ThemeFontError::UnsupportedFormat)
            );
        }
    }

    #[test]
    fn declared_kind_must_match_detected_flavor() {
        assert_eq!(
            prepare_theme_font(GEIST, ThemeFontKind::OpenType),
            Err(ThemeFontError::FormatMismatch)
        );
        let mut otto = OPEN_TYPE.to_vec();
        otto.extend_from_slice(&[0u8; 60]);
        assert_eq!(
            prepare_theme_font(&otto, ThemeFontKind::TrueType),
            Err(ThemeFontError::FormatMismatch)
        );
    }

    #[test]
    fn rejects_corrupted_truncated_and_garbage_fonts() {
        for bytes in [
            &GEIST[..GEIST.len() / 2],
            &GEIST[..64],
            &GEIST[..4],
        ] {
            assert_eq!(
                prepare_theme_font(bytes, ThemeFontKind::TrueType),
                Err(ThemeFontError::InvalidFont)
            );
        }
        let mut otto = OPEN_TYPE.to_vec();
        otto.extend_from_slice(b"not a font");
        assert_eq!(
            prepare_theme_font(&otto, ThemeFontKind::OpenType),
            Err(ThemeFontError::InvalidFont)
        );
    }

    #[test]
    fn rejects_encoded_input_over_cap_before_detection() {
        assert_eq!(
            prepare_theme_font(&vec![0u8; MAX_ENCODED_BYTES + 1], ThemeFontKind::TrueType),
            Err(ThemeFontError::EncodedTooLarge)
        );
    }

    #[test]
    fn output_limit_discards_partial_sanitized_bytes() {
        // Show the sanitizer does emit bytes before crossing a small cap.
        let mut sink = BoundedSink::new(1024);
        assert!(fontsan::process_and_write(&mut sink, GEIST).is_err());
        assert!(sink.over_limit || sink.allocation_failed);
        assert!(!sink.bytes.is_empty());

        assert_eq!(
            prepare_with_limit(GEIST, ThemeFontKind::TrueType, 1024),
            Err(ThemeFontError::OutputTooLarge)
        );
    }

    #[test]
    fn bounded_sink_enforces_limit_gaps_and_overflow() {
        let mut sink = BoundedSink::new(8);
        sink.write_all(&[1, 2]).unwrap();
        sink.seek(SeekFrom::Start(5)).unwrap();
        sink.write_all(&[3, 4, 5]).unwrap();
        assert_eq!(sink.into_inner(), [1, 2, 0, 0, 0, 3, 4, 5]);

        // A gap past the limit is refused at seek time.
        let mut sink = BoundedSink::new(8);
        assert!(sink.seek(SeekFrom::Start(9)).is_err());
        assert!(sink.over_limit);
        assert!(sink.bytes.is_empty());

        // Negative relative seeks are refused.
        let mut sink = BoundedSink::new(8);
        sink.write_all(&[1]).unwrap();
        assert!(sink.seek(SeekFrom::Current(-2)).is_err());
        assert!(sink.seek(SeekFrom::End(-2)).is_err());

        // Huge start positions are refused without arithmetic wrap.
        let mut sink = BoundedSink::new(8);
        assert!(sink.seek(SeekFrom::Start(u64::MAX)).is_err());
        assert!(sink.over_limit);
        assert!(sink.bytes.is_empty());

        // A write crossing the limit is refused and stored nothing.
        let mut sink = BoundedSink::new(2);
        assert!(sink.write_all(&[1, 2, 3]).is_err());
        assert!(sink.over_limit);
        assert!(sink.bytes.is_empty());

        // Position plus write length overflow is refused.
        let mut sink = BoundedSink::new(usize::MAX);
        sink.seek(SeekFrom::Start(usize::MAX as u64)).unwrap();
        assert!(sink.write_all(&[1]).is_err());
        assert!(sink.over_limit);
    }
}
