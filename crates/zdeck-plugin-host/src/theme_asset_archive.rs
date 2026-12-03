//! Bounded, read-only inspection of an asset-bearing schema-3 theme archive.
//!
//! This is inspection only. It validates the ZIP container, the exact manifest shape, the
//! fallback package, the presentation profile and static CSS references, then returns the
//! original whole-ZIP identity plus each declared asset's still-encoded bytes. It never decodes
//! or normalizes an image/font, never writes a cache, and never installs or activates a theme.
//!
//! Static CSS references are checked against declared image/font kinds, including `@font-face`
//! format hints and rejection of `local()` sources. Dynamic CSS resources still depend on the
//! isolated renderer's CSP; this inspection is not a complete resource sandbox.
//! License text is preserved, not legally verified: declaration labels and nonempty notices do
//! not prove that every required asset notice or redistribution permission is present.
use std::collections::{HashMap, HashSet};
use std::io::{Cursor, Read};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use zip::{CompressionMethod, ZipArchive};
use zdeck_schema::theme_package::ThemePackage;

use crate::archive_container::{portable_path, preflight, Limits};
use crate::theme_archive::{validate_fallback, Presentation};
use crate::theme_css::{prepare_asset_stylesheet, PreparedStylesheet, StylesheetAssetKind};

pub const MAX_ARCHIVE_BYTES: usize = 16 * 1024 * 1024;
const MAX_MANIFEST_BYTES: usize = 16 * 1024;
const MAX_CSS_BYTES: usize = 32 * 1024;
const MAX_LICENSE_BYTES: usize = 16 * 1024;
const MAX_ASSETS: usize = 16;
const MAX_FONTS: usize = 4;
const MAX_ENTRIES: usize = 19;
const MAX_IMAGE_BYTES: usize = 8 * 1024 * 1024;
const MAX_FONT_BYTES: usize = 2 * 1024 * 1024;
const MAX_ASSET_BYTES: usize = 16 * 1024 * 1024;
const MAX_PATH_BYTES: usize = 120;
const MAX_PATH_COMPONENTS: usize = 4;
const INVALID: &str = "This is not a supported zDeck asset theme archive. Use exactly manifest.json, surface.css, LICENSE.txt and declared assets/ files, stored without ZIP extras, links or encryption.";
const FILES: [&str; 3] = ["manifest.json", "surface.css", "LICENSE.txt"];
const LIMITS: Limits = Limits {
    archive_bytes: MAX_ARCHIVE_BYTES as u64,
    // The largest allowed member; fonts are capped more tightly once the manifest names them.
    file_bytes: MAX_IMAGE_BYTES as u64,
    total_bytes: MAX_ARCHIVE_BYTES as u64,
    entries: MAX_ENTRIES,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AssetKind {
    Png,
    Jpeg,
    Webp,
    Ttf,
    Otf,
}

impl AssetKind {
    fn extension_matches(self, path: &str) -> bool {
        match self {
            Self::Png => path.ends_with(".png"),
            Self::Jpeg => path.ends_with(".jpg") || path.ends_with(".jpeg"),
            Self::Webp => path.ends_with(".webp"),
            Self::Ttf => path.ends_with(".ttf"),
            Self::Otf => path.ends_with(".otf"),
        }
    }

    fn max_encoded(self) -> usize {
        match self {
            Self::Ttf | Self::Otf => MAX_FONT_BYTES,
            Self::Png | Self::Jpeg | Self::Webp => MAX_IMAGE_BYTES,
        }
    }

    fn is_font(self) -> bool {
        matches!(self, Self::Ttf | Self::Otf)
    }
}

/// One declared asset in manifest order. `bytes` stays encoded exactly as stored; decoding and
/// normalization belong to the separate preparation worker.
#[derive(Debug)]
pub struct InspectedAsset {
    pub path: String,
    pub kind: AssetKind,
    pub license: String,
    pub bytes: Vec<u8>,
}

/// Validated inspection result. The caller keeps ownership of the original ZIP bytes; only its
/// SHA-256 is returned here.
#[derive(Debug)]
pub struct InspectedAssetTheme {
    pub package: ThemePackage,
    pub presentation: Value,
    pub stylesheet: PreparedStylesheet,
    pub license_text: String,
    pub digest: String,
    pub assets: Vec<InspectedAsset>,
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
    assets: Vec<AssetDeclaration>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AssetDeclaration {
    path: String,
    kind: AssetKind,
    license: String,
}

fn integer(value: &Value, expected: u32) -> bool {
    value.as_f64().is_some_and(|number| {
        number.is_finite() && number.fract() == 0.0 && number == expected as f64
    })
}

fn text(bytes: &[u8], max: usize) -> Result<&str, &'static str> {
    if bytes.len() > max || bytes.starts_with(&[0xEF, 0xBB, 0xBF]) || bytes.contains(&0) {
        return Err(INVALID);
    }
    std::str::from_utf8(bytes).map_err(|_| INVALID)
}

fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn asset_path(path: &str) -> bool {
    path.strip_prefix("assets/").is_some()
        && path.len() <= MAX_PATH_BYTES
        && path.split('/').count() <= MAX_PATH_COMPONENTS
        && portable_path(path, false).is_ok()
}

fn license_valid(license: &str) -> bool {
    !license.is_empty()
        && license.trim() == license
        && license.len() <= 80
        && !license.chars().any(char::is_control)
}

fn parse_manifest(text: &str) -> Result<Manifest, &'static str> {
    let manifest: Manifest = serde_json::from_str(text).map_err(|_| INVALID)?;
    if !integer(&manifest.schema, 3)
        || manifest.kind != "zdeck-theme"
        || manifest.stylesheet != "surface.css"
        || manifest.license != "LICENSE.txt"
        || validate_fallback(&manifest.fallback).is_err()
        || !manifest.presentation.valid()
        || manifest.assets.len() > MAX_ASSETS
    {
        return Err(INVALID);
    }
    let mut paths = HashSet::new();
    let mut fonts = 0;
    for asset in &manifest.assets {
        if !asset_path(&asset.path)
            || !asset.kind.extension_matches(&asset.path)
            || !license_valid(&asset.license)
            || !paths.insert(asset.path.as_str())
        {
            return Err(INVALID);
        }
        if asset.kind.is_font() {
            fonts += 1;
            if fonts > MAX_FONTS {
                return Err(INVALID);
            }
        }
    }
    Ok(manifest)
}

fn read_member(
    zip: &mut ZipArchive<Cursor<&[u8]>>,
    index: usize,
    limit: usize,
) -> Result<Vec<u8>, &'static str> {
    let mut entry = zip.by_index(index).map_err(|_| INVALID)?;
    let expected = entry.size();
    if expected > limit as u64 {
        return Err(INVALID);
    }
    let mut content = Vec::with_capacity(expected as usize);
    // One byte past the declared size bounds a lying header and reaches EOF for the CRC check.
    let written = (&mut entry)
        .take(expected + 1)
        .read_to_end(&mut content)
        .map_err(|_| INVALID)?;
    if written != expected as usize {
        return Err(INVALID);
    }
    Ok(content)
}

fn exact_file(checked: &crate::archive_container::Preflight<'_>, name: &str) -> bool {
    matches!(checked.paths.get(&name.to_ascii_lowercase()), Some((original, false)) if original == name)
}

pub fn inspect_asset_theme_archive(bytes: &[u8]) -> Result<InspectedAssetTheme, &'static str> {
    if bytes.len() > MAX_ARCHIVE_BYTES {
        return Err(INVALID);
    }
    let mut checked = preflight(bytes, LIMITS).map_err(|_| INVALID)?;
    if checked.files < FILES.len() || checked.files > MAX_ENTRIES {
        return Err(INVALID);
    }
    for name in FILES {
        if !exact_file(&checked, name) {
            return Err(INVALID);
        }
    }

    let mut names = Vec::with_capacity(checked.zip.len());
    let mut sizes = Vec::with_capacity(checked.zip.len());
    for index in 0..checked.zip.len() {
        let entry = checked.zip.by_index(index).map_err(|_| INVALID)?;
        if entry.is_dir() || entry.compression() != CompressionMethod::Stored {
            return Err(INVALID);
        }
        names.push(entry.name().map_err(|_| INVALID)?.to_string());
        sizes.push(entry.size());
    }
    let manifest_index = names.iter().position(|name| name == "manifest.json").ok_or(INVALID)?;
    let manifest_bytes = read_member(&mut checked.zip, manifest_index, MAX_MANIFEST_BYTES)?;
    let manifest = parse_manifest(text(&manifest_bytes, MAX_MANIFEST_BYTES)?)?;

    if checked.files != FILES.len() + manifest.assets.len() {
        return Err(INVALID);
    }
    let mut expected: HashSet<&str> = FILES.into_iter().collect();
    for asset in &manifest.assets {
        expected.insert(&asset.path);
    }
    if names.len() != expected.len() || !names.iter().all(|name| expected.contains(name.as_str())) {
        return Err(INVALID);
    }

    let mut positions: HashMap<&str, usize> = HashMap::new();
    for (index, name) in names.iter().enumerate() {
        positions.insert(name.as_str(), index);
    }

    let mut declared_bytes = 0usize;
    for asset in &manifest.assets {
        let index = *positions.get(asset.path.as_str()).ok_or(INVALID)?;
        let size = usize::try_from(sizes[index]).map_err(|_| INVALID)?;
        if size > asset.kind.max_encoded() {
            return Err(INVALID);
        }
        declared_bytes = declared_bytes.checked_add(size).ok_or(INVALID)?;
        if declared_bytes > MAX_ASSET_BYTES {
            return Err(INVALID);
        }
    }

    let css_index = *positions.get("surface.css").ok_or(INVALID)?;
    let license_index = *positions.get("LICENSE.txt").ok_or(INVALID)?;
    let css = read_member(&mut checked.zip, css_index, MAX_CSS_BYTES)?;
    let css = text(&css, MAX_CSS_BYTES)?;
    let license = read_member(&mut checked.zip, license_index, MAX_LICENSE_BYTES)?;
    let license = text(&license, MAX_LICENSE_BYTES)?;
    if license.is_empty() {
        return Err(INVALID);
    }

    let declared_kinds = manifest.assets.iter().map(|asset| {
        let kind = match asset.kind {
            AssetKind::Ttf => StylesheetAssetKind::TrueType,
            AssetKind::Otf => StylesheetAssetKind::OpenType,
            _ => StylesheetAssetKind::Image,
        };
        (asset.path.clone(), kind)
    }).collect();
    let stylesheet = prepare_asset_stylesheet(css.as_bytes(), &declared_kinds).map_err(|_| INVALID)?;

    let mut assets = Vec::with_capacity(manifest.assets.len());
    let mut read_bytes = 0usize;
    for asset in manifest.assets {
        let index = *positions.get(asset.path.as_str()).ok_or(INVALID)?;
        let limit = asset.kind.max_encoded();
        let scheduled = usize::try_from(sizes[index]).map_err(|_| INVALID)?;
        read_bytes = read_bytes.checked_add(scheduled).ok_or(INVALID)?;
        if read_bytes > MAX_ASSET_BYTES {
            return Err(INVALID);
        }
        let bytes = read_member(&mut checked.zip, index, limit)?;
        assets.push(InspectedAsset {
            path: asset.path,
            kind: asset.kind,
            license: asset.license,
            bytes,
        });
    }

    Ok(InspectedAssetTheme {
        package: manifest.fallback,
        presentation: serde_json::to_value(&manifest.presentation).map_err(|_| INVALID)?,
        stylesheet,
        license_text: license.to_string(),
        digest: hex(Sha256::digest(bytes)),
        assets,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;
    use zip::ZipWriter;

    const PACKAGE: &str = include_str!("../../../tests/fixtures/theme-packages/midnight-maze.json");
    const PNG: &[u8] = include_bytes!("theme_image_fixtures/tiny.png");
    const OTF: &[u8] = include_bytes!("theme_font_fixtures/minimal-cff.otf");

    fn manifest(assets: Value) -> Vec<u8> {
        let fallback: Value = serde_json::from_str(PACKAGE).unwrap();
        serde_json::to_vec(&serde_json::json!({
            "schema": 3,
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
            "assets": assets
        }))
        .unwrap()
    }

    fn asset(path: &str, kind: &str, license: &str) -> Value {
        serde_json::json!({ "path": path, "kind": kind, "license": license })
    }

    fn entries(css: &[u8], license: &[u8], manifest: Vec<u8>, assets: Vec<(&str, &[u8])>) -> Vec<(String, Vec<u8>)> {
        let mut entries = vec![
            ("manifest.json".into(), manifest),
            ("surface.css".into(), css.to_vec()),
            ("LICENSE.txt".into(), license.to_vec()),
        ];
        entries.extend(assets.into_iter().map(|(name, bytes)| (name.to_string(), bytes.to_vec())));
        entries
    }

    fn zip_entries(entries: &[(String, Vec<u8>)], method: CompressionMethod) -> Vec<u8> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in entries {
            zip.start_file(name, SimpleFileOptions::default().compression_method(method)).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    #[test]
    fn shared_settings_survive_asset_archive_fallback_validation() {
        let cases: Vec<Value> = serde_json::from_slice(include_bytes!("../../../tests/fixtures/theme-packages/settings-cases.json")).unwrap();
        for case in cases {
            let mut value: Value = serde_json::from_slice(&manifest(serde_json::json!([]))).unwrap();
            value["fallback"]["settings"] = case["settings"].clone();
            let bytes = zip_entries(&entries(b".deck { color: #ffffff; }", b"MIT", serde_json::to_vec(&value).unwrap(), vec![]), CompressionMethod::Stored);
            let result = inspect_asset_theme_archive(&bytes);
            assert_eq!(result.is_ok(), case["valid"].as_bool().unwrap(), "{}", case["name"]);
            if let Ok(parsed) = result { assert!(parsed.package.valid()); }
        }
    }

    fn valid() -> Vec<u8> {
        let assets = serde_json::json!([
            asset("assets/paper.png", "png", "MIT"),
            asset("assets/body.otf", "otf", "OFL-1.1")
        ]);
        zip_entries(
            &entries(
                b".deck { background: url(\"assets/paper.png\"); }\n@font-face { font-family: x; src: url(\"assets/body.otf\"); }\n",
                b"MIT\n",
                manifest(assets),
                vec![("assets/paper.png", PNG), ("assets/body.otf", OTF)],
            ),
            CompressionMethod::Stored,
        )
    }

    fn rejected(bytes: &[u8]) {
        assert_eq!(inspect_asset_theme_archive(bytes).unwrap_err(), INVALID);
    }

    fn manifest_with(edit: impl FnOnce(&mut Value)) -> Value {
        let mut value: Value = serde_json::from_slice(&manifest(serde_json::json!([]))).unwrap();
        edit(&mut value);
        value
    }

    fn assert_manifest_rejected(edit: impl FnOnce(&mut Value)) {
        let bytes = zip_entries(
            &entries(b".deck { color: red; }\n", b"MIT\n", serde_json::to_vec(&manifest_with(edit)).unwrap(), vec![]),
            CompressionMethod::Stored,
        );
        rejected(&bytes);
    }

    #[test]
    fn accepts_images_and_fonts_with_encoded_bytes_in_manifest_order() {
        let bytes = valid();
        let inspected = inspect_asset_theme_archive(&bytes).unwrap();
        assert_eq!(inspected.package.id, "midnight-maze");
        assert_eq!(inspected.license_text, "MIT\n");
        assert_eq!(inspected.digest, hex(Sha256::digest(&bytes)));
        assert_eq!(inspected.assets.len(), 2);
        assert_eq!(inspected.assets[0].path, "assets/paper.png");
        assert_eq!(inspected.assets[0].kind, AssetKind::Png);
        assert_eq!(inspected.assets[0].license, "MIT");
        assert_eq!(inspected.assets[0].bytes, PNG);
        assert_eq!(inspected.assets[1].path, "assets/body.otf");
        assert_eq!(inspected.assets[1].kind, AssetKind::Otf);
        assert_eq!(inspected.assets[1].bytes, OTF);
        assert_eq!(inspected.presentation["sliderAxis"], "horizontal");
        assert_eq!(inspected.stylesheet.urls.len(), 2);
        assert!(!inspected.stylesheet.css.contains("assets/paper.png"));
    }

    #[test]
    fn accepts_no_assets_and_whole_zip_digest_tracks_license_and_asset_bytes() {
        let empty = zip_entries(
            &entries(b".deck { color: red; }\n", b"MIT\n", manifest(serde_json::json!([])), vec![]),
            CompressionMethod::Stored,
        );
        assert!(inspect_asset_theme_archive(&empty).unwrap().assets.is_empty());

        let one = |license: &[u8], image: &[u8]| {
            zip_entries(
                &entries(
                    b".deck { background: url(\"assets/a.png\"); }\n",
                    license,
                    manifest(serde_json::json!([asset("assets/a.png", "png", "MIT")])),
                    vec![("assets/a.png", image)],
                ),
                CompressionMethod::Stored,
            )
        };
        let first = inspect_asset_theme_archive(&one(b"MIT\n", PNG)).unwrap();
        let license = inspect_asset_theme_archive(&one(b"Apache-2.0\n", PNG)).unwrap();
        let image = inspect_asset_theme_archive(&one(b"MIT\n", b"different-bytes")).unwrap();
        assert_eq!(first.package, license.package);
        assert_eq!(first.package, image.package);
        assert_ne!(first.digest, license.digest);
        assert_ne!(first.digest, image.digest);
    }

    #[test]
    fn rejects_missing_extra_aliased_and_undeclared_entries() {
        let assets = serde_json::json!([asset("assets/a.png", "png", "MIT")]);
        let css = b".deck { background: url(\"assets/a.png\"); }\n";
        rejected(&zip_entries(
            &entries(css, b"MIT\n", manifest(assets.clone()), vec![]),
            CompressionMethod::Stored,
        ));
        rejected(&zip_entries(
            &entries(css, b"MIT\n", manifest(assets.clone()), vec![("assets/a.png", PNG), ("assets/b.png", PNG)]),
            CompressionMethod::Stored,
        ));
        rejected(&zip_entries(
            &entries(css, b"MIT\n", manifest(assets.clone()), vec![("Assets/a.png", PNG)]),
            CompressionMethod::Stored,
        ));
        rejected(&zip_entries(
            &entries(css, b"MIT\n", manifest(assets), vec![("assets/a.PNG", PNG)]),
            CompressionMethod::Stored,
        ));
        rejected(&zip_entries(
            &entries(b".deck { color: red; }\n", b"MIT\n", manifest(serde_json::json!([])), vec![("assets/a.png", PNG)]),
            CompressionMethod::Stored,
        ));
    }

    #[test]
    fn rejects_bad_paths_and_kind_extensions() {
        for (path, kind, name) in [
            ("paper.png", "png", "paper.png"),
            ("/assets/a.png", "png", "/assets/a.png"),
            ("assets/../a.png", "png", "assets/../a.png"),
            ("assets/a/b/c/d.png", "png", "assets/a/b/c/d.png"),
            ("assets/a.png", "jpeg", "assets/a.png"),
            ("assets/a.jpg", "png", "assets/a.jpg"),
            ("assets/a.ttf", "otf", "assets/a.ttf"),
            ("assets/CON.png", "png", "assets/CON.png"),
        ] {
            let bytes = zip_entries(
                &entries(
                    b".deck { color: red; }\n",
                    b"MIT\n",
                    manifest(serde_json::json!([asset(path, kind, "MIT")])),
                    vec![(name, PNG)],
                ),
                CompressionMethod::Stored,
            );
            rejected(&bytes);
        }
        let long = format!("assets/{}.png", "a".repeat(MAX_PATH_BYTES));
        let bytes = zip_entries(
            &entries(
                b".deck { color: red; }\n",
                b"MIT\n",
                manifest(serde_json::json!([asset(&long, "png", "MIT")])),
                vec![(&long, PNG)],
            ),
            CompressionMethod::Stored,
        );
        rejected(&bytes);
    }

    #[test]
    fn rejects_ambiguous_metadata_duplicate_and_unknown_keys() {
        assert_manifest_rejected(|value| value["schema"] = serde_json::json!(2));
        assert_manifest_rejected(|value| value["schema"] = serde_json::json!(3.5));
        assert_manifest_rejected(|value| value["schema"] = serde_json::json!("3"));
        assert_manifest_rejected(|value| value["kind"] = serde_json::json!("other"));
        assert_manifest_rejected(|value| value["stylesheet"] = serde_json::json!("other.css"));
        assert_manifest_rejected(|value| value["license"] = serde_json::json!("other.txt"));
        assert_manifest_rejected(|value| value["extra"] = serde_json::json!(true));
        assert_manifest_rejected(|value| value["fallback"]["appearance"]["base"] = serde_json::json!("light"));
        assert_manifest_rejected(|value| value["fallback"]["extra"] = serde_json::json!(true));
        assert_manifest_rejected(|value| value["presentation"]["extra"] = serde_json::json!(true));
        assert_manifest_rejected(|value| {
            value["presentation"]["rules"][0]["defaultColumns"] = serde_json::json!(5)
        });
        assert_manifest_rejected(|value| {
            value["assets"] = serde_json::json!([{ "path": "assets/a.png", "kind": "png", "license": "MIT", "extra": true }])
        });
        assert_manifest_rejected(|value| {
            value["assets"] = serde_json::json!([{ "path": "assets/a.png", "kind": "png" }])
        });
        assert_manifest_rejected(|value| {
            value["assets"] = serde_json::json!([
                asset("assets/a.png", "png", "MIT"),
                asset("assets/a.png", "png", "MIT")
            ])
        });
        assert_manifest_rejected(|value| {
            value["assets"] = serde_json::json!([asset("assets/a.png", "png", " MIT")])
        });
        assert_manifest_rejected(|value| {
            value["assets"] = serde_json::json!([asset("assets/a.png", "png", "M\u{7f}IT")])
        });

        let raw = String::from_utf8(manifest(serde_json::json!([asset("assets/a.png", "png", "MIT")]))).unwrap();
        for duplicated in [
            raw.replacen("\"kind\":", "\"kind\":\"other\",\"kind\":", 1),
            raw.replacen("\"bg\":", "\"bg\":\"#ffffff\",\"bg\":", 1),
            raw.replacen("\"sliderAxis\":", "\"sliderAxis\":\"vertical\",\"sliderAxis\":", 1),
            raw.replacen("\"license\":\"MIT\"", "\"license\":\"MIT\",\"license\":\"MIT\"", 1),
        ] {
            let bytes = zip_entries(
                &entries(
                    b".deck { color: red; }\n",
                    b"MIT\n",
                    duplicated.into_bytes(),
                    vec![("assets/a.png", PNG)],
                ),
                CompressionMethod::Stored,
            );
            rejected(&bytes);
        }
    }

    #[test]
    fn asset_license_metadata_has_inclusive_utf8_byte_limits() {
        for license in ["M".repeat(80), "é".repeat(40)] {
            let text = manifest(serde_json::json!([asset("assets/a.png", "png", &license)]));
            assert!(parse_manifest(std::str::from_utf8(&text).unwrap()).is_ok());
        }
        for license in ["M".repeat(81), "é".repeat(41), String::new(), "MIT ".into(), "MIT\n".into()] {
            let text = manifest(serde_json::json!([asset("assets/a.png", "png", &license)]));
            assert!(parse_manifest(std::str::from_utf8(&text).unwrap()).is_err());
        }
    }

    #[test]
    fn rejects_asset_and_font_counts() {
        let mut assets = Vec::new();
        let mut paths = Vec::new();
        for index in 0..=MAX_ASSETS {
            paths.push(format!("assets/{index}.png"));
        }
        for path in &paths {
            assets.push(asset(path, "png", "MIT"));
        }
        let files: Vec<(&str, &[u8])> = paths.iter().map(|path| (path.as_str(), PNG)).collect();
        rejected(&zip_entries(
            &entries(b".deck { color: red; }\n", b"MIT\n", manifest(Value::Array(assets)), files),
            CompressionMethod::Stored,
        ));

        let mut assets = Vec::new();
        let mut paths = Vec::new();
        for index in 0..=MAX_FONTS {
            paths.push(format!("assets/{index}.otf"));
        }
        for path in &paths {
            assets.push(asset(path, "otf", "OFL-1.1"));
        }
        let files: Vec<(&str, &[u8])> = paths.iter().map(|path| (path.as_str(), OTF)).collect();
        rejected(&zip_entries(
            &entries(b".deck { color: red; }\n", b"MIT\n", manifest(Value::Array(assets)), files),
            CompressionMethod::Stored,
        ));
    }

    #[test]
    fn rejects_bounded_file_and_whole_archive_caps() {
        let css = vec![b' '; MAX_CSS_BYTES + 1];
        rejected(&zip_entries(
            &entries(&css, b"MIT\n", manifest(serde_json::json!([])), vec![]),
            CompressionMethod::Stored,
        ));
        let license = vec![b'M'; MAX_LICENSE_BYTES + 1];
        rejected(&zip_entries(
            &entries(b".deck { color: red; }\n", &license, manifest(serde_json::json!([])), vec![]),
            CompressionMethod::Stored,
        ));
        let mut manifest_bytes = manifest(serde_json::json!([]));
        manifest_bytes.resize(MAX_MANIFEST_BYTES + 1, b' ');
        rejected(&zip_entries(
            &entries(b".deck { color: red; }\n", b"MIT\n", manifest_bytes, vec![]),
            CompressionMethod::Stored,
        ));

        let image = vec![0u8; MAX_IMAGE_BYTES + 1];
        rejected(&zip_entries(
            &entries(
                b".deck { color: red; }\n",
                b"MIT\n",
                manifest(serde_json::json!([asset("assets/a.png", "png", "MIT")])),
                vec![("assets/a.png", &image)],
            ),
            CompressionMethod::Stored,
        ));
        let font = vec![0u8; MAX_FONT_BYTES + 1];
        rejected(&zip_entries(
            &entries(
                b".deck { color: red; }\n",
                b"MIT\n",
                manifest(serde_json::json!([asset("assets/a.otf", "otf", "MIT")])),
                vec![("assets/a.otf", &font)],
            ),
            CompressionMethod::Stored,
        ));
        rejected(&vec![0u8; MAX_ARCHIVE_BYTES + 1]);
    }

    #[test]
    fn rejects_crc_tampering_compression_directories_and_links() {
        let mut crc = valid();
        let position = crc.windows(8).position(|window| window == b"\x89PNG\r\n\x1a\n").unwrap();
        crc[position] ^= 1;
        rejected(&crc);

        let assets = serde_json::json!([asset("assets/a.png", "png", "MIT")]);
        rejected(&zip_entries(
            &entries(
                b".deck { background: url(\"assets/a.png\"); }\n",
                b"MIT\n",
                manifest(assets),
                vec![("assets/a.png", PNG)],
            ),
            CompressionMethod::Deflated,
        ));

        let mut directory = entries(b".deck { color: red; }\n", b"MIT\n", manifest(serde_json::json!([])), vec![]);
        directory.push(("assets/".into(), Vec::new()));
        rejected(&zip_entries(&directory, CompressionMethod::Stored));
    }

    #[test]
    fn archive_enforces_declared_css_resource_kinds() {
        for css in [
            ".deck { background: url('assets/body.otf'); }",
            "@font-face { font-family: Test; src: url('assets/paper.png'); }",
            "@font-face { font-family: Test; src: local('Test'), url('assets/body.otf'); }",
            "@font-face { font-family: Test; src: url('assets/body.otf') format('woff2'); }",
        ] {
            let declarations = serde_json::json!([
                asset("assets/paper.png", "png", "MIT"),
                asset("assets/body.otf", "otf", "MIT"),
            ]);
            rejected(&zip_entries(&entries(css.as_bytes(), b"MIT\n", manifest(declarations),
                vec![("assets/paper.png", PNG), ("assets/body.otf", OTF)]), CompressionMethod::Stored));
        }
    }

    #[test]
    fn rejects_imports_and_undeclared_or_external_static_urls() {
        for css in [
            b"@import \"other.css\";\n".as_slice(),
            b".deck { background: url(\"assets/missing.png\"); }\n".as_slice(),
            b".deck { background: url(\"https://evil.example/x.png\"); }\n".as_slice(),
            b".deck { background: url(\"data:image/png;base64,AAAA\"); }\n".as_slice(),
            b".deck { background: url(\"assets/a.png?v=1\"); }\n".as_slice(),
        ] {
            let assets = serde_json::json!([asset("assets/a.png", "png", "MIT")]);
            rejected(&zip_entries(
                &entries(css, b"MIT\n", manifest(assets), vec![("assets/a.png", PNG)]),
                CompressionMethod::Stored,
            ));
        }
    }
}
