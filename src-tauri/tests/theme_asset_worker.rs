//! Real application-binary tests for the hidden theme asset worker protocol.
//! These launch the compiled binary directly; no GUI is initialized.

use std::io::Write;
use std::process::{Command, Output, Stdio};

const EXE: &str = env!("CARGO_BIN_EXE_zDeck");
const MAGIC: &[u8; 4] = b"ZDAW";
const VERSION: u8 = 1;
const HEADER_LEN: usize = 18;
const TINY_PNG: &[u8] = include_bytes!("../../crates/zdeck-plugin-host/src/theme_image_fixtures/tiny.png");
const GEIST: &[u8] = include_bytes!("../../src/assets/Geist-Variable.ttf");

fn run_worker(kind: &str, input: &[u8]) -> Output {
    let mut child = Command::new(EXE)
        .args(["--theme-asset-worker", kind])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn worker");
    child
        .stdin
        .take()
        .expect("worker stdin")
        .write_all(input)
        .expect("write worker input");
    child.wait_with_output().expect("wait for worker")
}

fn run_args(args: &[&str]) -> Output {
    Command::new(EXE)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .expect("run worker arguments")
}

fn parse_response(kind: u8, output: &[u8]) -> (u32, u32, &[u8]) {
    assert!(output.len() >= HEADER_LEN);
    assert_eq!(&output[0..4], MAGIC);
    assert_eq!(output[4], VERSION);
    assert_eq!(output[5], kind);
    let width = u32::from_be_bytes(output[6..10].try_into().unwrap());
    let height = u32::from_be_bytes(output[10..14].try_into().unwrap());
    let length = u32::from_be_bytes(output[14..18].try_into().unwrap()) as usize;
    assert_eq!(output.len(), HEADER_LEN + length);
    (width, height, &output[HEADER_LEN..])
}

#[test]
fn static_rasters_normalize_through_the_worker() {
    for (code, kind, input) in [
        (1, "image-png", TINY_PNG),
        (2, "image-jpeg", include_bytes!("../../crates/zdeck-plugin-host/src/theme_image_fixtures/tiny.jpg").as_slice()),
        (3, "image-webp", include_bytes!("../../crates/zdeck-plugin-host/src/theme_image_fixtures/tiny.webp").as_slice()),
    ] {
        let output = run_worker(kind, input);
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        assert!(output.stderr.is_empty());
        let (width, height, png) = parse_response(code, &output.stdout);
        assert_eq!((width, height), (2, 2));
        assert!(png.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));
        assert!(png.ends_with(b"IEND\xaeB`\x82"));
    }
}

#[test]
fn original_cff_and_cff2_sanitize_through_the_worker() {
    for input in [
        include_bytes!("../../crates/zdeck-plugin-host/src/theme_font_fixtures/minimal-cff.otf").as_slice(),
        include_bytes!("../../crates/zdeck-plugin-host/src/theme_font_fixtures/minimal-cff2.otf").as_slice(),
    ] {
        let output = run_worker("font-otf", input);
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        assert!(output.stderr.is_empty());
        let (width, height, sfnt) = parse_response(5, &output.stdout);
        assert_eq!((width, height), (0, 0));
        assert!(sfnt.starts_with(b"OTTO"));
        assert_ne!(sfnt, input);
    }
}

#[test]
fn geist_font_sanitizes_through_the_worker() {
    let output = run_worker("font-ttf", GEIST);
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    assert!(output.stderr.is_empty());
    let (width, height, sfnt) = parse_response(4, &output.stdout);
    assert_eq!((width, height), (0, 0));
    assert!(sfnt.starts_with(&[0x00, 0x01, 0x00, 0x00]));
    assert_ne!(sfnt, GEIST);
}

#[test]
fn invalid_compressed_and_oversize_fonts_are_rejected() {
    let mut compressed = b"wOFF".to_vec();
    compressed.extend_from_slice(&[0u8; 60]);
    let oversized = vec![0u8; 2 * 1024 * 1024 + 1];
    for input in [b"not a font".as_slice(), compressed.as_slice(), oversized.as_slice()] {
        let output = run_worker("font-ttf", input);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.starts_with("theme asset worker:"), "{stderr}");
        assert!(stderr.len() < 128, "{stderr}");
    }
}

#[test]
fn unknown_and_extra_worker_arguments_exit_without_gui() {
    for args in [
        ["--theme-asset-worker", "not-a-kind"].as_slice(),
        ["--theme-asset-worker", "image-png", "extra"].as_slice(),
        ["--theme-asset-worker"].as_slice(),
    ] {
        let output = run_args(args);
        assert!(!output.status.success());
        assert!(output.stdout.is_empty());
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(stderr.starts_with("theme asset worker:"), "{stderr}");
        assert!(stderr.len() < 128, "{stderr}");
    }
}
