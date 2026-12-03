//! Bounded whole-archive preparation for asset-bearing schema-3 themes.
//!
//! One global job slot runs at most one preparation at a time, including future preview and
//! restore callers. A busy attempt fails instead of queueing. Inspection (ZIP/CSS parsing) runs
//! on `spawn_blocking`, then each asset is prepared sequentially through the native worker; there
//! is no in-process codec path. Any failure drops the whole partially prepared result.
//!
//! The whole-archive deadline is 60 seconds after the slot is acquired. A worker already running
//! is never cancelled by the deadline: it finishes its own fixed 10-second bound and only then is
//! the total checked, so a preparation can exceed 60 seconds by at most one worker run. User
//! cancellation detaches the owned bounded job rather than cancelling it: the job retains its
//! global permit until inspection and any active worker finish or explicitly time out/reap.
//!
//! The returned descriptor is a render description, not an installation: no store, catalog index,
//! cache or activation lives here. Original asset paths, source ZIP bytes and encoded asset bytes
//! are never serialized. Licence declarations and text are preserved, not legally verified.

use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tokio::sync::{Semaphore, TryAcquireError};
use zdeck_plugin_host::theme_asset_archive::{
    inspect_asset_theme_archive, AssetKind, InspectedAssetTheme,
};
use zdeck_schema::theme_package::{CustomThemeReference, ThemePackage};

use crate::theme_asset_worker::{prepare_asset, AssetKind as WorkerKind, PreparedAsset};

pub const VALIDATOR_VERSION: &str = "theme-assets-2";
pub const MAX_ARCHIVE_BYTES: usize = zdeck_plugin_host::theme_asset_archive::MAX_ARCHIVE_BYTES;
const MAX_TOTAL_ASSET_BYTES: usize = 32 * 1024 * 1024;
const MAX_TOTAL_PIXELS: u64 = 8_388_608;
const MAX_DESCRIPTOR_BYTES: usize = 768 * 1024;
const WHOLE_ARCHIVE_TIMEOUT: Duration = Duration::from_secs(60);

const ERROR_INVALID: &str = "This theme archive cannot be prepared.";
const ERROR_BUSY: &str = "Another theme preparation is already running.";
const ERROR_FAILED: &str = "Theme asset preparation failed.";
const ERROR_TIMED_OUT: &str = "Theme asset preparation timed out.";
const ERROR_LIMIT: &str = "Theme assets exceed their preparation limits.";
const ERROR_BINDING: &str = "Theme stylesheet references an undeclared asset.";
const ERROR_DESCRIPTOR: &str = "Theme descriptor exceeds its size limit.";

static SLOT: OnceLock<Arc<Semaphore>> = OnceLock::new();

fn slot() -> &'static Arc<Semaphore> {
    SLOT.get_or_init(|| Arc::new(Semaphore::new(1)))
}

/// Deterministic native descriptor. Field order is serialization order; no map is serialized.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedThemeDescriptor {
    pub schema: u32,
    pub reference: CustomThemeReference,
    pub validator_version: &'static str,
    pub package: ThemePackage,
    pub presentation: serde_json::Value,
    pub css: String,
    pub urls: Vec<PreparedThemeUrl>,
    pub assets: Vec<PreparedThemeAssetDescriptor>,
    pub license_text: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedThemeUrl {
    pub placeholder: String,
    pub asset_key: String,
}

/// Image rows carry dimensions; font rows omit them entirely.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedThemeAssetDescriptor {
    pub key: String,
    pub kind: &'static str,
    pub mime: &'static str,
    pub digest: String,
    pub bytes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    pub license: String,
}

/// One normalized asset, keyed to the descriptor. Bytes are public only after every check passed;
/// this is not an installation or an activation.
#[derive(Debug)]
pub struct PreparedThemeAsset {
    pub key: String,
    pub bytes: Vec<u8>,
}

/// A fully prepared archive. `descriptor_bytes` is the exact serialized form; `descriptor_digest`
/// hashes those bytes and never substitutes for the original ZIP digest in `reference`.
#[derive(Debug)]
pub struct PreparedThemeArchive {
    pub descriptor: PreparedThemeDescriptor,
    pub descriptor_bytes: Vec<u8>,
    pub descriptor_digest: String,
    pub assets: Vec<PreparedThemeAsset>,
}

/// Prepare a whole schema-3 archive under one global job slot.
pub async fn prepare_theme_archive(
    bytes: &[u8],
) -> Result<PreparedThemeArchive, &'static str> {
    if bytes.len() > MAX_ARCHIVE_BYTES {
        return Err(ERROR_INVALID);
    }
    let permit = match slot().clone().try_acquire_owned() {
        Ok(permit) => permit,
        Err(TryAcquireError::NoPermits) => return Err(ERROR_BUSY),
        Err(TryAcquireError::Closed) => return Err(ERROR_FAILED),
    };
    let source = bytes.to_vec();
    // Dropping the caller's future must not release the slot while a decoder still runs.
    tokio::spawn(async move {
        let _permit = permit;
        prepare_owned_archive(source).await
    }).await.map_err(|_| ERROR_FAILED)?
}

async fn prepare_owned_archive(source: Vec<u8>) -> Result<PreparedThemeArchive, &'static str> {
    let deadline = tokio::time::Instant::now() + WHOLE_ARCHIVE_TIMEOUT;
    let inspected = tokio::task::spawn_blocking(move || inspect_asset_theme_archive(&source))
        .await
        .map_err(|_| ERROR_FAILED)??;

    let mut prepared = Vec::with_capacity(inspected.assets.len());
    let mut total_bytes = 0;
    let mut total_pixels = 0;
    for asset in &inspected.assets {
        if tokio::time::Instant::now() >= deadline {
            return Err(ERROR_TIMED_OUT);
        }
        let prepared_asset = prepare_asset(worker_kind(asset.kind), &asset.bytes)
            .await
            .map_err(|error| match error {
                crate::theme_asset_worker::AssetWorkerError::TimedOut => ERROR_TIMED_OUT,
                _ => ERROR_FAILED,
            })?;
        // The worker cannot be interrupted safely here; check the total after it finishes.
        if tokio::time::Instant::now() >= deadline {
            return Err(ERROR_TIMED_OUT);
        }
        // Charge immediately, not after every output has already accumulated in memory.
        charge((&mut total_bytes, &mut total_pixels), prepared_asset.bytes.len(),
            prepared_asset.width, prepared_asset.height, MAX_TOTAL_ASSET_BYTES, MAX_TOTAL_PIXELS)?;
        prepared.push(prepared_asset);
    }

    assemble(inspected, prepared)
}

fn worker_kind(kind: AssetKind) -> WorkerKind {
    match kind {
        AssetKind::Png => WorkerKind::Png,
        AssetKind::Jpeg => WorkerKind::Jpeg,
        AssetKind::Webp => WorkerKind::Webp,
        AssetKind::Ttf => WorkerKind::TrueType,
        AssetKind::Otf => WorkerKind::OpenType,
    }
}

fn declared_mime(kind: AssetKind) -> &'static str {
    match kind {
        AssetKind::Ttf => "font/ttf",
        AssetKind::Otf => "font/otf",
        AssetKind::Png | AssetKind::Jpeg | AssetKind::Webp => "image/png",
    }
}

fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Charge one prepared asset against the cumulative budgets, before its bytes are retained.
fn charge(
    (total_bytes, total_pixels): (&mut usize, &mut u64),
    add_bytes: usize,
    width: u32,
    height: u32,
    max_bytes: usize,
    max_pixels: u64,
) -> Result<(), &'static str> {
    let pixels = u64::from(width)
        .checked_mul(u64::from(height))
        .and_then(|pixels| total_pixels.checked_add(pixels))
        .ok_or(ERROR_LIMIT)?;
    let bytes = total_bytes.checked_add(add_bytes).ok_or(ERROR_LIMIT)?;
    if bytes > max_bytes || pixels > max_pixels {
        return Err(ERROR_LIMIT);
    }
    *total_bytes = bytes;
    *total_pixels = pixels;
    Ok(())
}

/// Validate worker results, allocate keys, enforce cumulative quotas and build the descriptor.
fn assemble(
    inspected: InspectedAssetTheme,
    prepared: Vec<PreparedAsset>,
) -> Result<PreparedThemeArchive, &'static str> {
    if prepared.len() != inspected.assets.len() {
        return Err(ERROR_FAILED);
    }
    let mut keys: HashMap<&str, String> = HashMap::with_capacity(inspected.assets.len());
    let mut assets = Vec::with_capacity(inspected.assets.len());
    let mut descriptors = Vec::with_capacity(inspected.assets.len());
    let mut total_bytes = 0usize;
    let mut total_pixels = 0u64;

    for (index, (declared, prepared)) in inspected.assets.iter().zip(prepared).enumerate() {
        let key = format!("a{index}");
        let mime = declared_mime(declared.kind);
        if prepared.content_type != mime {
            return Err(ERROR_FAILED);
        }
        if prepared.bytes.is_empty() {
            return Err(ERROR_FAILED);
        }
        match declared.kind {
            AssetKind::Ttf | AssetKind::Otf => {
                if prepared.width != 0 || prepared.height != 0 {
                    return Err(ERROR_FAILED);
                }
                if prepared.bytes.len() > zdeck_plugin_host::theme_font::MAX_OUTPUT_BYTES {
                    return Err(ERROR_LIMIT);
                }
            }
            AssetKind::Png | AssetKind::Jpeg | AssetKind::Webp => {
                if prepared.width == 0
                    || prepared.height == 0
                    || prepared.width > zdeck_plugin_host::theme_image::MAX_DIMENSION
                    || prepared.height > zdeck_plugin_host::theme_image::MAX_DIMENSION
                    || u64::from(prepared.width) * u64::from(prepared.height)
                        > zdeck_plugin_host::theme_image::MAX_PIXELS
                {
                    return Err(ERROR_FAILED);
                }
                if prepared.bytes.len() > zdeck_plugin_host::theme_image::MAX_OUTPUT_BYTES {
                    return Err(ERROR_LIMIT);
                }
            }
        }
        let (width, height) = (prepared.width, prepared.height);
        charge(
            (&mut total_bytes, &mut total_pixels),
            prepared.bytes.len(),
            width,
            height,
            MAX_TOTAL_ASSET_BYTES,
            MAX_TOTAL_PIXELS,
        )?;

        let digest = hex(Sha256::digest(&prepared.bytes));
        descriptors.push(PreparedThemeAssetDescriptor {
            key: key.clone(),
            kind: if matches!(declared.kind, AssetKind::Ttf | AssetKind::Otf) {
                "font"
            } else {
                "image"
            },
            mime,
            digest,
            bytes: prepared.bytes.len(),
            width: (!matches!(declared.kind, AssetKind::Ttf | AssetKind::Otf)).then_some(width),
            height: (!matches!(declared.kind, AssetKind::Ttf | AssetKind::Otf)).then_some(height),
            license: declared.license.clone(),
        });
        keys.insert(declared.path.as_str(), key.clone());
        assets.push(PreparedThemeAsset { key, bytes: prepared.bytes });
    }

    let mut urls = Vec::with_capacity(inspected.stylesheet.urls.len());
    for url in inspected.stylesheet.urls {
        let asset_key = keys.get(url.path.as_str()).ok_or(ERROR_BINDING)?.clone();
        urls.push(PreparedThemeUrl { placeholder: url.placeholder, asset_key });
    }

    let package = inspected.package;
    let descriptor = PreparedThemeDescriptor {
        schema: 1,
        reference: CustomThemeReference {
            id: package.id.clone(),
            version: package.version.clone(),
            digest: inspected.digest,
        },
        validator_version: VALIDATOR_VERSION,
        package,
        presentation: inspected.presentation,
        css: inspected.stylesheet.css,
        urls,
        assets: descriptors,
        license_text: inspected.license_text,
    };
    let descriptor_bytes = serde_json::to_vec(&descriptor).map_err(|_| ERROR_FAILED)?;
    if descriptor_bytes.len() > MAX_DESCRIPTOR_BYTES {
        return Err(ERROR_DESCRIPTOR);
    }
    let descriptor_digest = hex(Sha256::digest(&descriptor_bytes));
    Ok(PreparedThemeArchive { descriptor, descriptor_bytes, descriptor_digest, assets })
}

#[cfg(test)]
mod tests {
    use super::*;
    use zdeck_plugin_host::theme_asset_archive::InspectedAsset;
    use zdeck_plugin_host::theme_css::{PreparedStylesheet, StylesheetUrl};

    #[tokio::test]
    async fn busy_slot_rejects_before_inspection() {
        let permit = slot().clone().try_acquire_owned().unwrap();
        // Invalid input would otherwise reach inspection; busy must win first.
        assert_eq!(prepare_theme_archive(b"not a zip").await.unwrap_err(), ERROR_BUSY);
        drop(permit);
        assert_eq!(slot().available_permits(), 1);
    }

    const PACKAGE: &str = include_str!("../../tests/fixtures/theme-packages/midnight-maze.json");
    const PNG: &[u8] = include_bytes!(
        "../../crates/zdeck-plugin-host/src/theme_image_fixtures/tiny.png"
    );
    const OTF: &[u8] = include_bytes!(
        "../../crates/zdeck-plugin-host/src/theme_font_fixtures/minimal-cff.otf"
    );

    fn inspected(assets: Vec<InspectedAsset>, urls: Vec<StylesheetUrl>) -> InspectedAssetTheme {
        InspectedAssetTheme {
            package: serde_json::from_str(PACKAGE).unwrap(),
            presentation: serde_json::json!({ "sliderAxis": "horizontal", "rules": [] }),
            stylesheet: PreparedStylesheet { css: ".deck { color: red; }".into(), urls },
            license_text: "MIT\n".into(),
            digest: "00".repeat(32),
            assets,
        }
    }

    fn declared(path: &str, kind: AssetKind, bytes: &[u8]) -> InspectedAsset {
        InspectedAsset { path: path.into(), kind, license: "MIT".into(), bytes: bytes.to_vec() }
    }

    fn image_asset(bytes: Vec<u8>) -> PreparedAsset {
        PreparedAsset { content_type: "image/png", bytes, width: 1, height: 1 }
    }

    fn font_asset(bytes: Vec<u8>) -> PreparedAsset {
        PreparedAsset { content_type: "font/otf", bytes, width: 0, height: 0 }
    }

    fn binding(placeholder: &str, path: &str) -> StylesheetUrl {
        StylesheetUrl { placeholder: placeholder.into(), path: path.into() }
    }

    fn sample() -> (InspectedAssetTheme, Vec<PreparedAsset>) {
        let source = inspected(
            vec![
                declared("assets/paper.png", AssetKind::Png, PNG),
                declared("assets/body.otf", AssetKind::Otf, OTF),
            ],
            vec![
                binding("zdeck-asset-a0", "assets/paper.png"),
                binding("zdeck-asset-a1", "assets/body.otf"),
            ],
        );
        (source, vec![image_asset(PNG.to_vec()), font_asset(OTF.to_vec())])
    }

    #[test]
    fn descriptor_carries_settings_without_executing_or_discarding_them() {
        let (mut source, prepared) = sample();
        let cases: Vec<serde_json::Value> = serde_json::from_slice(include_bytes!("../../tests/fixtures/theme-packages/settings-cases.json")).unwrap();
        source.package.settings = serde_json::from_value(cases[1]["settings"].clone()).unwrap();
        let expected = source.package.settings.clone();
        let result = assemble(source, prepared).unwrap();
        let value: serde_json::Value = serde_json::from_slice(&result.descriptor_bytes).unwrap();
        let package: ThemePackage = serde_json::from_value(value["package"].clone()).unwrap();
        assert_eq!(package.settings, expected);
        assert!(package.valid());
    }

    #[test]
    fn budget_helper_rejects_artificial_overage() {
        let (mut bytes, mut pixels) = (0usize, 0u64);
        charge((&mut bytes, &mut pixels), 6, 2, 2, 10, 10).unwrap();
        assert_eq!((bytes, pixels), (6, 4));
        assert_eq!(charge((&mut bytes, &mut pixels), 5, 0, 0, 10, 10), Err(ERROR_LIMIT));
        assert_eq!(charge((&mut bytes, &mut pixels), 1, 3, 3, 10, 10), Err(ERROR_LIMIT));
        assert_eq!((bytes, pixels), (6, 4));
    }

    #[test]
    fn descriptor_shape_omits_original_paths_and_is_deterministic() {
        let (source, prepared) = sample();
        let first = assemble(source, prepared).unwrap();
        let (source, prepared) = sample();
        let second = assemble(source, prepared).unwrap();
        assert_eq!(first.descriptor_bytes, second.descriptor_bytes);
        assert_eq!(first.descriptor_digest, second.descriptor_digest);
        assert_eq!(first.descriptor_digest, hex(Sha256::digest(&first.descriptor_bytes)));

        let json = String::from_utf8(first.descriptor_bytes.clone()).unwrap();
        assert!(!json.contains("assets/"));
        assert!(!json.contains("paper.png"));
        assert!(!json.contains("body.otf"));
        assert!(json.contains("\"validatorVersion\":\"theme-assets-2\""));
        assert!(json.contains("\"schema\":1"));

        let value: serde_json::Value = serde_json::from_str(&json).unwrap();
        let assets = value["assets"].as_array().unwrap();
        assert_eq!(assets.len(), 2);
        assert_eq!(assets[0]["kind"], "image");
        assert_eq!(assets[0]["mime"], "image/png");
        assert_eq!(assets[0]["key"], "a0");
        assert_eq!(assets[0]["width"], 1);
        assert_eq!(assets[1]["kind"], "font");
        assert_eq!(assets[1]["mime"], "font/otf");
        assert_eq!(assets[1]["key"], "a1");
        assert!(assets[1].get("width").is_none());
        assert!(assets[1].get("height").is_none());
        assert_eq!(value["urls"][0]["assetKey"], "a0");
        assert_eq!(value["urls"][1]["assetKey"], "a1");
        assert_eq!(first.assets[0].key, "a0");
        assert_eq!(first.assets[0].bytes, PNG);

        // Fixed field order: key, kind, mime, digest, bytes, width, height, license.
        for field in ["\"digest\"", "\"bytes\"", "\"width\"", "\"height\"", "\"license\""] {
            assert!(json.contains(field));
        }
        let key_at = json.find("\"key\":\"a0\"").unwrap();
        assert!(key_at < json.find("\"kind\":\"image\"").unwrap());
        assert!(json.find("\"kind\":\"image\"").unwrap() < json.find("\"mime\"").unwrap());
    }

    #[test]
    fn unknown_stylesheet_binding_is_rejected() {
        let source = inspected(
            vec![declared("assets/paper.png", AssetKind::Png, PNG)],
            vec![binding("zdeck-asset-a0", "assets/missing.png")],
        );
        let result = assemble(source, vec![image_asset(PNG.to_vec())]);
        assert_eq!(result.unwrap_err(), ERROR_BINDING);
    }

    #[test]
    fn mismatched_worker_result_is_rejected() {
        let source = inspected(
            vec![declared("assets/paper.png", AssetKind::Png, PNG)],
            vec![],
        );
        assert!(assemble(source, vec![font_asset(PNG.to_vec())]).is_err());

        let source = inspected(
            vec![declared("assets/body.otf", AssetKind::Otf, OTF)],
            vec![],
        );
        assert!(assemble(source, vec![image_asset(OTF.to_vec())]).is_err());
    }

    #[test]
    fn serialized_descriptor_cap_is_enforced() {
        let mut source = inspected(vec![], vec![]);
        source.stylesheet.css = "x".repeat(MAX_DESCRIPTOR_BYTES);
        assert_eq!(assemble(source, vec![]).unwrap_err(), ERROR_DESCRIPTOR);
    }

    #[test]
    fn aggregate_quota_checked_before_retaining_output() {
        let mut source = inspected(vec![], vec![]);
        let mut prepared = Vec::new();
        for _ in 0..3 {
            source.assets.push(declared("assets/paper.png", AssetKind::Png, PNG));
            let mut asset = image_asset(PNG.to_vec());
            asset.width = 2000;
            asset.height = 2000;
            prepared.push(asset);
        }
        assert_eq!(assemble(source, prepared).unwrap_err(), ERROR_LIMIT);
    }
}
