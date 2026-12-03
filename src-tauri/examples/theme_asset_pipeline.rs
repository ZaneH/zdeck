//! Native theme asset pipeline evidence: worker -> review -> install -> restart -> resource read.
//!
//! This is a test-only example, not an application entry point. It has the same hidden worker
//! gate as `main`, so the review's `current_exe()` worker launch is this example binary rather
//! than the integration test binary. It uses only public library APIs. No GUI, IPC command
//! layer, import activation or production bypass is involved.
//!
//! Usage: cargo build --example theme_asset_pipeline
//!        theme_asset_pipeline --pipeline <archive.zip> <new-store-root>

use std::path::PathBuf;
use std::sync::Arc;

use deck_lib::theme_asset_catalog::OBJECTS_DIR_NAME;
use deck_lib::theme_asset_review::ThemeAssetReviewInbox;
use deck_lib::theme_asset_store::ThemeAssetObjects;
use deck_lib::theme_store::{ThemeAvailability, ThemeStore, ThemeStoreError};
use sha2::{Digest, Sha256};

struct OwnedRoot {
    path: PathBuf,
}

impl Drop for OwnedRoot {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn hex(bytes: impl AsRef<[u8]>) -> String {
    bytes.as_ref().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn sha256(bytes: &[u8]) -> String {
    hex(Sha256::digest(bytes))
}

fn main() {
    // Must run before argument parsing, exactly like the application's `main`.
    if let Some(code) = deck_lib::theme_asset_worker::run_worker_if_requested() {
        std::process::exit(code);
    }
    let mut args = std::env::args_os();
    let _program = args.next();
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--pipeline")) {
        eprintln!("pipeline: expected --pipeline <archive.zip> <new-store-root>");
        std::process::exit(2);
    }
    let (Some(archive), Some(root), None) = (args.next(), args.next(), args.next()) else {
        eprintln!("pipeline: expected --pipeline <archive.zip> <new-store-root>");
        std::process::exit(2);
    };
    let root = PathBuf::from(root);
    // Never delete a directory this process did not create.
    assert!(!root.exists(), "pipeline: store root already exists");
    std::fs::create_dir(&root).expect("exclusively create owned store root");
    let owned = OwnedRoot { path: root.clone() };

    let original = std::fs::read(archive).expect("read fixture archive");
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .expect("tokio runtime");
    runtime.block_on(run(&original, &owned.path));
}

async fn run(original: &[u8], root: &std::path::Path) {
    let original_digest = sha256(original);
    let inbox = Arc::new(ThemeAssetReviewInbox::new());

    // Native worker preparation through `current_exe()`, the same binary re-entered via its
    // hidden worker gate.
    let view = inbox.prepare(original.to_vec()).await.expect("prepare archive");
    assert_eq!(view.reference.digest, original_digest);
    assert_eq!(view.asset_count, 2);
    assert_eq!(view.validator_version, "theme-assets-2");

    let prepared_descriptor = inbox
        .read_descriptor(&view.review_id, &view.descriptor_digest)
        .await
        .expect("read staged descriptor");
    assert_eq!(sha256(&prepared_descriptor), view.descriptor_digest);
    assert_eq!(prepared_descriptor.len(), view.descriptor_bytes);

    let descriptor: serde_json::Value =
        serde_json::from_slice(&prepared_descriptor).expect("descriptor JSON");
    let rows = descriptor["assets"].as_array().expect("asset rows");
    assert_eq!(rows.len(), 2);
    let mut staged_assets = Vec::new();
    for (index, row) in rows.iter().enumerate() {
        let key = row["key"].as_str().expect("asset key");
        assert_eq!(key, format!("a{index}"));
        let bytes = inbox
            .read_asset(&view.review_id, &view.descriptor_digest, key)
            .await
            .expect("read staged asset");
        assert_eq!(bytes.len(), row["bytes"].as_u64().unwrap() as usize);
        assert_eq!(sha256(&bytes), row["digest"].as_str().unwrap());
        match row["mime"].as_str().unwrap() {
            "image/png" => {
                assert!(bytes.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))
            }
            "font/otf" => assert!(bytes.starts_with(b"OTTO")),
            mime => panic!("unexpected prepared mime: {mime}"),
        }
        staged_assets.push((key.to_owned(), row["mime"].as_str().unwrap().to_owned(), bytes));
    }

    // Explicit install of the exact reviewed bytes, addressed by the opaque review id only.
    let store = Arc::new(ThemeStore::new(root.to_path_buf()));
    inbox
        .install(&view.review_id, store.clone())
        .await
        .expect("install reviewed archive");
    drop(store);

    // A fresh store over the same root is the restart boundary: no in-memory review state.
    let restarted = ThemeStore::new(root.to_path_buf());
    let summary = restarted.catalog_summary().await.expect("catalog summary");
    assert_eq!(summary.themes.len(), 1);
    let row = &summary.themes[0];
    assert_eq!(row.availability, ThemeAvailability::Ready);
    assert_eq!(row.reference, view.reference);
    let hint = row.descriptor_hint.as_ref().expect("prepared descriptor hint");

    let descriptor_bytes = restarted
        .resource_descriptor(&row.reference, &hint.validator_version, &hint.descriptor_digest)
        .await
        .expect("resource descriptor");
    assert_eq!(descriptor_bytes, prepared_descriptor);
    for (key, _mime, expected) in &staged_assets {
        let bytes = restarted
            .resource_asset(
                &row.reference,
                &hint.validator_version,
                &hint.descriptor_digest,
                key,
            )
            .await
            .expect("resource asset");
        assert_eq!(&bytes, expected);
    }

    // The raw whole ZIP is still stored and verified by its original digest.
    let objects = ThemeAssetObjects::new(root.join(OBJECTS_DIR_NAME));
    assert_eq!(
        objects.read_original(&original_digest).expect("original archive"),
        original
    );

    // Exact hints only: no stale generation, missing key or legacy-source fallback.
    let mut stale = hint.descriptor_digest.clone();
    stale.replace_range(..2, "00");
    if stale == hint.descriptor_digest {
        stale.replace_range(..2, "11");
    }
    assert!(matches!(
        restarted
            .resource_descriptor(&row.reference, &hint.validator_version, &stale)
            .await,
        Err(ThemeStoreError::InvalidCatalog { .. })
    ));
    assert!(matches!(
        restarted
            .resource_asset(&row.reference, &hint.validator_version, &hint.descriptor_digest, "a2")
            .await,
        Err(ThemeStoreError::NotFound { .. })
    ));
    assert!(matches!(
        restarted.read_legacy_source(&row.reference).await,
        Err(ThemeStoreError::NotFound { .. })
    ));

    println!("pipeline: original_zip_bytes {} sha256 {}", original.len(), original_digest);
    println!(
        "pipeline: review_assets {} descriptor_bytes {} descriptor_sha256 {}",
        staged_assets.len(),
        descriptor_bytes.len(),
        hint.descriptor_digest
    );
    for (key, mime, bytes) in &staged_assets {
        println!(
            "pipeline: asset {} mime {} bytes {} sha256 {}",
            key, mime, bytes.len(), sha256(bytes)
        );
    }
    println!("pipeline: restart_themes {} availability ready", summary.themes.len());
    println!("pipeline: resource_descriptor_match true");
    println!("pipeline: resource_assets_match {}", staged_assets.len());
    println!("pipeline: stale_hint_refused true");
    println!("pipeline: missing_key_refused true");
    println!("pipeline: legacy_fallback_refused true");
    println!("pipeline: raw_original_match true");
    println!("pipeline: cleanup_owned_root true");
}
