//! Bounded, read-only inspection of a Terminal style theme archive.
//!
//! A source string is the exact archive bytes encoded as
//! `zdeck-archive:` + canonical standard base64. The archive is never
//! extracted: it must be a ZIP32 with exactly three stored root files, and the
//! manifest's fallback package, presentation profile and stylesheet are
//! validated before any host may persist or apply the source.
use std::collections::{HashMap, HashSet};
use std::io::Read;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use zip::CompressionMethod;
use zdeck_schema::deck::Theme;
use zdeck_schema::plugin::identifier;
use zdeck_schema::theme_package::{parse_theme_package, ThemePackage};

use crate::archive_container::{preflight, Limits};
use crate::theme_css::prepare_stylesheet;

pub const SOURCE_PREFIX: &str = "zdeck-archive:";
pub const MAX_ARCHIVE_BYTES: usize = 64 * 1024;
/// Prefix plus the padded standard-base64 length of a maximal archive.
pub const MAX_ARCHIVE_SOURCE_BYTES: usize =
    SOURCE_PREFIX.len() + 4 * ((MAX_ARCHIVE_BYTES + 2) / 3);

const MAX_BASE64_BYTES: usize = 4 * ((MAX_ARCHIVE_BYTES + 2) / 3);
const MAX_MANIFEST_BYTES: usize = 16 * 1024;
const MAX_CSS_BYTES: usize = 32 * 1024;
const MAX_LICENSE_BYTES: usize = 16 * 1024;
const LIMITS: Limits = Limits {
    archive_bytes: MAX_ARCHIVE_BYTES as u64,
    file_bytes: MAX_CSS_BYTES as u64,
    total_bytes: MAX_ARCHIVE_BYTES as u64,
    entries: 3,
};
const FILES: [&str; 3] = ["manifest.json", "surface.css", "LICENSE.txt"];
const INVALID: &str = "This is not a supported zDeck Terminal theme archive. Use exactly manifest.json, surface.css and LICENSE.txt, stored without ZIP extras, links or encryption.";

/// A validated archive source: the fallback package, canonical source text and
/// the SHA-256 of the whole ZIP (not of the base64 text).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedStyleTheme {
    pub package: ThemePackage,
    pub source: String,
    pub digest: String,
}

fn invalid() -> &'static str {
    INVALID
}

fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn text(bytes: &[u8], max: usize) -> Result<&str, &'static str> {
    if bytes.len() > max || bytes.starts_with(&[0xEF, 0xBB, 0xBF]) || bytes.contains(&0) {
        return Err(invalid());
    }
    std::str::from_utf8(bytes).map_err(|_| invalid())
}

/// Accepts only the canonical source spelling; no whitespace, URL-safe alphabet,
/// alternate padding or oversized encoding.
pub fn inspect_style_theme_source(source: &str) -> Result<PreparedStyleTheme, &'static str> {
    let encoded = source.strip_prefix(SOURCE_PREFIX).ok_or_else(invalid)?;
    if encoded.len() > MAX_BASE64_BYTES {
        return Err(invalid());
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    if STANDARD.encode(&bytes) != encoded {
        return Err(invalid());
    }
    inspect_style_theme_archive(&bytes)
}

/// Shared by the native picker and persisted-source validation.
pub fn inspect_style_theme_archive(bytes: &[u8]) -> Result<PreparedStyleTheme, &'static str> {
    if bytes.len() > MAX_ARCHIVE_BYTES {
        return Err(invalid());
    }
    let mut checked = preflight(bytes, LIMITS).map_err(|_| invalid())?;
    if checked.files != FILES.len() || checked.paths.len() != FILES.len() {
        return Err(invalid());
    }
    for name in FILES {
        if !matches!(checked.paths.get(&name.to_ascii_lowercase()), Some((original, false)) if original == name) {
            return Err(invalid());
        }
    }

    let mut contents: HashMap<String, Vec<u8>> = HashMap::new();
    for index in 0..checked.zip.len() {
        let mut entry = checked.zip.by_index(index).map_err(|_| invalid())?;
        let name = entry.name().map_err(|_| invalid())?.to_string();
        if entry.is_dir()
            || entry.compression() != CompressionMethod::Stored
            || !FILES.contains(&name.as_str())
        {
            return Err(invalid());
        }
        let expected = entry.size();
        if expected > MAX_CSS_BYTES as u64 {
            return Err(invalid());
        }
        let mut content = Vec::with_capacity(expected as usize);
        // One byte past the declared size both bounds a lying header and makes the
        // following read reach EOF, where the ZIP reader checks the CRC.
        let written = (&mut entry)
            .take(expected + 1)
            .read_to_end(&mut content)
            .map_err(|_| invalid())?;
        if written != expected as usize {
            return Err(invalid());
        }
        if contents.insert(name, content).is_some() {
            return Err(invalid());
        }
    }
    if contents.len() != FILES.len() {
        return Err(invalid());
    }

    let manifest_bytes = contents.get("manifest.json").ok_or_else(invalid)?;
    let manifest = parse_manifest(text(manifest_bytes, MAX_MANIFEST_BYTES)?)?;
    let css = text(contents.get("surface.css").ok_or_else(invalid)?, MAX_CSS_BYTES)?;
    let license = text(contents.get("LICENSE.txt").ok_or_else(invalid)?, MAX_LICENSE_BYTES)?;
    if license.is_empty() {
        return Err(invalid());
    }
    // No archive assets are declared, so any static resource URL or import is
    // rejected here. Runtime-synthesized URLs remain the renderer CSP's job.
    prepare_stylesheet(css.as_bytes(), &HashSet::new()).map_err(|_| invalid())?;

    Ok(PreparedStyleTheme {
        package: manifest.fallback,
        source: format!("{SOURCE_PREFIX}{}", STANDARD.encode(bytes)),
        digest: hex(Sha256::digest(bytes)),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    schema: Value,
    kind: String,
    fallback: ThemePackage,
    presentation: Presentation,
    stylesheet: String,
    license: String,
    assets: Vec<Value>,
}

fn parse_manifest(text: &str) -> Result<Manifest, &'static str> {
    let manifest: Manifest = serde_json::from_str(text).map_err(|_| invalid())?;
    if integer(&manifest.schema, 2, 2) != Some(2)
        || manifest.kind != "zdeck-theme"
        || manifest.stylesheet != "surface.css"
        || manifest.license != "LICENSE.txt"
        || !manifest.assets.is_empty()
        || validate_fallback(&manifest.fallback).is_err()
        || !manifest.presentation.valid()
    {
        return Err(invalid());
    }
    Ok(manifest)
}

/// Shared schema-2/schema-3 fallback rules: a valid package on the neutral dark base that the
/// shared byte-level package parser also accepts.
pub(crate) fn validate_fallback(package: &ThemePackage) -> Result<(), &'static str> {
    if !package.valid() || package.appearance.base != Theme::Dark {
        return Err(invalid());
    }
    if parse_theme_package(&serde_json::to_vec(package).map_err(|_| invalid())?).is_none() {
        return Err(invalid());
    }
    Ok(())
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Presentation {
    slider_axis: SliderAxis,
    rules: Vec<GeometryRule>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum SliderAxis {
    Horizontal,
    Vertical,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum PresentationKind {
    Button,
    Slider,
    Dial,
    ToggleSwitch,
    ToggleButton,
    Value,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct GeometryMatch {
    #[serde(default, deserialize_with = "non_null", skip_serializing_if = "Option::is_none")]
    action: Option<String>,
    #[serde(default, deserialize_with = "non_null", skip_serializing_if = "Option::is_none")]
    presentation: Option<PresentationKind>,
}

/// A present optional field must be its value, so `null` is rejected.
fn non_null<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    T::deserialize(deserializer).map(Some)
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct GeometryRule {
    #[serde(rename = "match")]
    matched: GeometryMatch,
    default_columns: Value,
    default_rows: Value,
    min_columns: Value,
    min_rows: Value,
    max_columns: Value,
    max_rows: Value,
    shape: String,
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "present_width")]
    min_width: Option<Value>,
}

// Keep explicit null distinct from an absent optional field.
fn present_width<'de, D: serde::Deserializer<'de>>(deserializer: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

fn integer(value: &Value, min: u32, max: u32) -> Option<u32> {
    let number = value.as_f64()?;
    (number.is_finite() && number.fract() == 0.0 && number >= min as f64 && number <= max as f64)
        .then_some(number as u32)
}

fn shape(value: &str) -> bool {
    value.len() <= 32
        && value.as_bytes().first().is_some_and(|byte| byte.is_ascii_lowercase())
        && value.bytes().all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-')
}

impl Presentation {
    pub(crate) fn valid(&self) -> bool {
        if !matches!(self.slider_axis, SliderAxis::Horizontal | SliderAxis::Vertical)
            || self.rules.is_empty() || self.rules.len() > 16 {
            return false;
        }
        self.rules.iter().enumerate().all(|(index, rule)| {
            let last = index + 1 == self.rules.len();
            let empty = rule.matched.action.is_none() && rule.matched.presentation.is_none();
            if empty != last {
                return false;
            }
            if rule.matched.action.as_deref().is_some_and(|action| !identifier(action)) {
                return false;
            }
            if rule.min_width.as_ref().is_some_and(|width| integer(width, 1, 4096).is_none()) {
                return false;
            }
            if !shape(&rule.shape) {
                return false;
            }
            let (Some(default_columns), Some(default_rows), Some(min_columns), Some(min_rows),
                Some(max_columns), Some(max_rows)) = (
                integer(&rule.default_columns, 1, 4),
                integer(&rule.default_rows, 1, 24),
                integer(&rule.min_columns, 1, 4),
                integer(&rule.min_rows, 1, 24),
                integer(&rule.max_columns, 1, 4),
                integer(&rule.max_rows, 1, 24),
            ) else {
                return false;
            };
            min_columns <= default_columns
                && default_columns <= max_columns
                && min_rows <= default_rows
                && default_rows <= max_rows
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;
    use zip::{CompressionMethod, ZipWriter};

    const PACKAGE: &str = include_str!("../../../tests/fixtures/theme-packages/midnight-maze.json");

    fn manifest() -> Vec<u8> {
        let fallback: Value = serde_json::from_str(PACKAGE).unwrap();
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

    fn entries(css: &[u8], license: &[u8], manifest: Vec<u8>) -> Vec<(String, Vec<u8>)> {
        vec![
            ("manifest.json".into(), manifest),
            ("surface.css".into(), css.to_vec()),
            ("LICENSE.txt".into(), license.to_vec()),
        ]
    }

    fn zip_entries(entries: &[(String, Vec<u8>)], method: CompressionMethod) -> Vec<u8> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            zip.start_file(name, SimpleFileOptions::default().compression_method(method)).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn archive(css: &[u8], license: &[u8], method: CompressionMethod) -> Vec<u8> {
        zip_entries(&entries(css, license, manifest()), method)
    }

    fn valid() -> Vec<u8> {
        archive(b".deck { color: #eef2ff; }\n", b"MIT\n", CompressionMethod::Stored)
    }

    fn rejected(bytes: &[u8]) {
        assert_eq!(inspect_style_theme_archive(bytes), Err(INVALID));
    }

    fn rule(value: &mut Value) -> &mut Value {
        &mut value["presentation"]["rules"][0]
    }

    fn manifest_with(edit: impl FnOnce(&mut Value)) -> Vec<u8> {
        let mut value: Value = serde_json::from_slice(&manifest()).unwrap();
        edit(&mut value);
        serde_json::to_vec(&value).unwrap()
    }

    fn assert_manifest_rejected(edit: impl FnOnce(&mut Value)) {
        let bytes = zip_entries(
            &entries(b".deck { color: red; }\n", b"MIT\n", manifest_with(edit)),
            CompressionMethod::Stored,
        );
        rejected(&bytes);
    }

    #[test]
    fn accepts_a_stored_archive_and_round_trips_the_canonical_source() {
        let bytes = valid();
        let prepared = inspect_style_theme_archive(&bytes).unwrap();
        assert_eq!(prepared.package.id, "midnight-maze");
        assert_eq!(prepared.package.appearance.base, Theme::Dark);
        assert_eq!(prepared.digest, hex(Sha256::digest(&bytes)));
        assert_eq!(prepared.source, format!("{SOURCE_PREFIX}{}", STANDARD.encode(&bytes)));
        assert_eq!(inspect_style_theme_source(&prepared.source).unwrap(), prepared);
    }

    #[test]
    fn css_and_license_content_change_whole_archive_identity() {
        let first = inspect_style_theme_archive(&archive(b".deck { color: red; }\n", b"MIT\n", CompressionMethod::Stored)).unwrap();
        let css = inspect_style_theme_archive(&archive(b".deck { color: blue; }\n", b"MIT\n", CompressionMethod::Stored)).unwrap();
        let license = inspect_style_theme_archive(&archive(b".deck { color: red; }\n", b"Apache-2.0\n", CompressionMethod::Stored)).unwrap();
        assert_eq!(first.package, css.package);
        assert_ne!(first.digest, css.digest);
        assert_ne!(first.digest, license.digest);
        assert_ne!(first.source, css.source);
        assert_ne!(first.source, license.source);
    }

    #[test]
    fn rejects_noncanonical_source_and_oversized_sources() {
        let bytes = valid();
        let source = format!("{SOURCE_PREFIX}{}", STANDARD.encode(&bytes));
        for bad in [
            source.to_uppercase(),
            format!("{source}="),
            format!("{SOURCE_PREFIX}{} ", STANDARD.encode(&bytes)),
            source.replace(SOURCE_PREFIX, "zdeck-archive:/"),
        ] {
            assert_eq!(inspect_style_theme_source(&bad), Err(INVALID));
        }
        assert_eq!(inspect_style_theme_source(&"a".repeat(MAX_ARCHIVE_SOURCE_BYTES + 1)), Err(INVALID));
    }

    #[test]
    fn rejects_extra_entries_directories_and_deflate() {
        let mut extra = entries(b".deck { color: red; }\n", b"MIT\n", manifest());
        extra.push(("scripts.js".into(), b"alert(1)".to_vec()));
        rejected(&zip_entries(&extra, CompressionMethod::Stored));

        let mut directory = entries(b".deck { color: red; }\n", b"MIT\n", manifest());
        directory.push(("assets/".into(), Vec::new()));
        rejected(&zip_entries(&directory, CompressionMethod::Stored));

        rejected(&archive(b".deck { color: red; }\n", b"MIT\n", CompressionMethod::Deflated));
    }

    #[test]
    fn rejects_static_scripts_fonts_images_urls_and_imports() {
        for css in [
            b".deck { background: url(\"scripts.js\"); }\n".as_slice(),
            b"@font-face { font-family: x; src: url(\"theme.woff2\"); }\n".as_slice(),
            b".deck { background-image: url(\"image.png\"); }\n".as_slice(),
            b"@import \"other.css\";\n".as_slice(),
            b"@unknown { .deck { color: red; } }\n".as_slice(),
        ] {
            rejected(&archive(css, b"MIT\n", CompressionMethod::Stored));
        }
    }

    #[test]
    fn rejects_bom_invalid_utf8_and_nul_in_every_file() {
        let mut bom = manifest();
        bom.splice(0..0, [0xEF, 0xBB, 0xBF]);
        rejected(&zip_entries(&entries(b".deck { color: red; }\n", b"MIT\n", bom), CompressionMethod::Stored));

        rejected(&zip_entries(
            &entries(b".deck { content: '\xFF'; }\n", b"MIT\n", manifest()),
            CompressionMethod::Stored,
        ));
        rejected(&zip_entries(
            &entries(b".deck { color: red; }\n", b"MIT\0\n", manifest()),
            CompressionMethod::Stored,
        ));
        rejected(&zip_entries(
            &entries(b".deck { color: red; }\n", b"", manifest()),
            CompressionMethod::Stored,
        ));
    }

    #[test]
    fn rejects_malformed_manifest_keys_schema_assets_and_fallback() {
        assert_manifest_rejected(|value| value["schema"] = serde_json::json!(1));
        assert_manifest_rejected(|value| value["schema"] = serde_json::json!(2.5));
        assert_manifest_rejected(|value| value["kind"] = serde_json::json!("other"));
        assert_manifest_rejected(|value| value["stylesheet"] = serde_json::json!("other.css"));
        assert_manifest_rejected(|value| value["license"] = serde_json::json!("other.txt"));
        assert_manifest_rejected(|value| value["assets"] = serde_json::json!([{ "path": "x" }]));
        assert_manifest_rejected(|value| value["extra"] = serde_json::json!(true));
        assert_manifest_rejected(|value| value["fallback"]["appearance"]["base"] = serde_json::json!("light"));
        assert_manifest_rejected(|value| value["fallback"]["extra"] = serde_json::json!(true));
        let raw = String::from_utf8(manifest()).unwrap();
        let duplicated = raw.replacen("\"kind\":", "\"kind\":\"other\",\"kind\":", 1);
        rejected(&zip_entries(
            &entries(b".deck { color: red; }\n", b"MIT\n", duplicated.into_bytes()),
            CompressionMethod::Stored,
        ));
    }

    #[test]
    fn optional_min_width_is_strict_and_preserves_old_serialization() {
        let value: Value = serde_json::from_slice(&manifest()).unwrap();
        let original = value["presentation"].clone();
        let parsed: Presentation = serde_json::from_value(original.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), original);
        for width in [1, 134, 4096] {
            let mut profile = original.clone();
            profile["rules"][0]["minWidth"] = serde_json::json!(width);
            let parsed: Presentation = serde_json::from_value(profile.clone()).unwrap();
            assert!(parsed.valid());
            assert_eq!(serde_json::to_value(parsed).unwrap(), profile);
        }
        for width in [serde_json::json!(null), serde_json::json!(0), serde_json::json!(-1),
            serde_json::json!(1.5), serde_json::json!(4097), serde_json::json!("134")] {
            assert_manifest_rejected(|value| rule(value)["minWidth"] = width);
        }
    }

    #[test]
    fn rejects_malformed_presentation_profiles() {
        assert_manifest_rejected(|value| value["presentation"]["extra"] = serde_json::json!(true));
        assert_manifest_rejected(|value| value["presentation"]["sliderAxis"] = serde_json::json!("diagonal"));
        assert_manifest_rejected(|value| value["presentation"]["rules"] = serde_json::json!([]));
        assert_manifest_rejected(|value| rule(value)["extra"] = serde_json::json!(true));
        assert_manifest_rejected(|value| rule(value)["defaultColumns"] = serde_json::json!(5));
        assert_manifest_rejected(|value| rule(value)["defaultRows"] = serde_json::json!(1.5));
        assert_manifest_rejected(|value| rule(value)["minColumns"] = serde_json::json!(2));
        assert_manifest_rejected(|value| rule(value)["shape"] = serde_json::json!("Auto"));
        assert_manifest_rejected(|value| rule(value)["shape"] = serde_json::json!("a".repeat(33)));
        assert_manifest_rejected(|value| rule(value)["match"] = serde_json::json!({ "action": "Bad Action" }));
        assert_manifest_rejected(|value| rule(value)["match"] = serde_json::json!({ "presentation": null }));
        assert_manifest_rejected(|value| rule(value)["match"] = serde_json::json!({ "presentation": "button", "extra": true }));
        assert_manifest_rejected(|value| rule(value)["match"] = serde_json::json!({ "action": "obs-scene" }));
        assert_manifest_rejected(|value| {
            let rules = &mut value["presentation"]["rules"];
            let mut second = rules[0].clone();
            second["match"] = serde_json::json!({ "action": "obs-scene" });
            rules.as_array_mut().unwrap().push(second);
        });
    }

    #[test]
    fn rejects_crc_tampering_and_header_cloaking() {
        let mut crc = valid();
        let position = crc.windows(8).position(|window| window == b".deck { ").unwrap();
        crc[position] = b'X';
        rejected(&crc);

        let mut cloaked = valid();
        let central = cloaked.windows(4).position(|window| window == b"PK\x01\x02").unwrap();
        cloaked[central + 20] ^= 1; // central compressed size
        rejected(&cloaked);
    }
}
