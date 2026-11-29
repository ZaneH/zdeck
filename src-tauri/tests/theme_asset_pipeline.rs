//! Runs the native pipeline example as a real process: worker preparation, explicit install,
//! restart over the same root, and exact resource reads. The example re-enters its own hidden
//! worker gate, so `current_exe()` points at a binary that really speaks the worker protocol.
//!
//! Boundary: this is not the Tauri GUI or the IPC command layer. It proves the public native
//! prepare/review/store/resource seams end to end; it makes no frontend or platform claim.

use std::path::{Path, PathBuf};
use std::process::Command;

use sha2::{Digest, Sha256};

fn example_binary() -> PathBuf {
    // Always ask Cargo to check freshness; an existing binary may predate the source under test.
    let example = Path::new(env!("CARGO_BIN_EXE_zDeck"))
        .parent()
        .expect("target profile directory")
        .join("examples")
        .join(format!("theme_asset_pipeline{}", std::env::consts::EXE_SUFFIX));
    {
        let cargo = std::env::var_os("CARGO").unwrap_or_else(|| "cargo".into());
        let output = Command::new(cargo)
            .args(["build", "--locked", "--offline", "--example", "theme_asset_pipeline"])
            .current_dir(env!("CARGO_MANIFEST_DIR"))
            .output()
            .expect("build pipeline example");
        assert!(
            output.status.success(),
            "building the pipeline example failed:\n{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    example
}

#[test]
fn native_pipeline_prepares_installs_restarts_and_reads_resources() {
    let example = example_binary();
    assert!(
        example.is_file(),
        "missing {}; run: cargo build --example theme_asset_pipeline",
        example.display()
    );
    let fixture = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/theme-assets/pipeline.zip");
    let original = std::fs::read(&fixture).expect("pipeline fixture");
    let original_digest = Sha256::digest(&original)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();

    let root = std::env::temp_dir().join(format!(
        "zdeck-theme-pipeline-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    assert!(!root.exists(), "temporary store root must not pre-exist");
    let output = Command::new(&example)
        .arg("--pipeline")
        .arg(&fixture)
        .arg(&root)
        .output()
        .expect("run pipeline example");
    let stdout = String::from_utf8(output.stdout).expect("pipeline stdout is UTF-8");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        output.status.success(),
        "pipeline failed: {}\nstdout:\n{stdout}",
        stderr
    );
    assert!(stderr.is_empty(), "unexpected stderr: {stderr}");

    // Evidence is counts and hashes only: no temp path or fixture path leaks into stdout.
    assert!(!stdout.contains(&root.to_string_lossy().into_owned()));
    assert!(!stdout.contains(&fixture.to_string_lossy().into_owned()));
    assert!(stdout.contains(&format!(
        "pipeline: original_zip_bytes {} sha256 {}",
        original.len(),
        original_digest
    )));
    let asset_lines: Vec<_> =
        stdout.lines().filter(|line| line.starts_with("pipeline: asset ")).collect();
    assert_eq!(asset_lines.len(), 2, "{stdout}");
    assert!(asset_lines[0].contains("asset a0 mime image/png"), "{stdout}");
    assert!(asset_lines[1].contains("asset a1 mime font/otf"), "{stdout}");
    for line in [
        "pipeline: review_assets 2 ",
        "pipeline: restart_themes 1 availability ready",
        "pipeline: resource_descriptor_match true",
        "pipeline: resource_assets_match 2",
        "pipeline: stale_hint_refused true",
        "pipeline: missing_key_refused true",
        "pipeline: legacy_fallback_refused true",
        "pipeline: raw_original_match true",
        "pipeline: cleanup_owned_root true",
    ] {
        assert!(stdout.contains(line), "missing {line:?} in:\n{stdout}");
    }
    assert!(!root.exists(), "example must remove its own store root");
}
