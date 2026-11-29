//! Crash and wall-timeout boundary for native theme assets.
//!
//! The parent launches the already-compiled application binary with a hidden argv gate and
//! exchanges bounded binary data over pipes. The worker runs the native image/font preparation
//! code before any GUI initialization and writes only a fully validated result.
//!
//! This is **not** an OS memory cap or sandbox. It bounds the encoded input and prepared output,
//! but image decoder and OpenType Sanitizer intermediate allocations are not capped. Hostile
//! archive assets remain disabled until the resource and three-OS activation gates are met.

use std::ffi::OsStr;
use std::io::{self, Read, Write};
use std::process::Stdio;
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use zdeck_plugin_host::theme_font::{self, ThemeFontKind};
use zdeck_plugin_host::theme_image::{self, ThemeImageKind};

const WORKER_FLAG: &str = "--theme-asset-worker";
const WORKER_TIMEOUT: Duration = Duration::from_secs(10);
const MAGIC: [u8; 4] = *b"ZDAW";
const VERSION: u8 = 1;
const HEADER_LEN: usize = 18;
const IMAGE_INPUT_LIMIT: usize = theme_image::MAX_ENCODED_BYTES;
const IMAGE_OUTPUT_LIMIT: usize = theme_image::MAX_OUTPUT_BYTES;
const FONT_INPUT_LIMIT: usize = theme_font::MAX_ENCODED_BYTES;
const FONT_OUTPUT_LIMIT: usize = theme_font::MAX_OUTPUT_BYTES;

/// The declared native asset kind for one worker request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssetKind {
    Png,
    Jpeg,
    Webp,
    TrueType,
    OpenType,
}

impl AssetKind {
    fn argv(self) -> &'static str {
        match self {
            Self::Png => "image-png",
            Self::Jpeg => "image-jpeg",
            Self::Webp => "image-webp",
            Self::TrueType => "font-ttf",
            Self::OpenType => "font-otf",
        }
    }

    fn from_argv(value: &str) -> Option<Self> {
        match value {
            "image-png" => Some(Self::Png),
            "image-jpeg" => Some(Self::Jpeg),
            "image-webp" => Some(Self::Webp),
            "font-ttf" => Some(Self::TrueType),
            "font-otf" => Some(Self::OpenType),
            _ => None,
        }
    }

    fn code(self) -> u8 {
        match self {
            Self::Png => 1,
            Self::Jpeg => 2,
            Self::Webp => 3,
            Self::TrueType => 4,
            Self::OpenType => 5,
        }
    }

    fn input_limit(self) -> usize {
        match self {
            Self::TrueType | Self::OpenType => FONT_INPUT_LIMIT,
            _ => IMAGE_INPUT_LIMIT,
        }
    }

    fn output_limit(self) -> usize {
        match self {
            Self::TrueType | Self::OpenType => FONT_OUTPUT_LIMIT,
            _ => IMAGE_OUTPUT_LIMIT,
        }
    }

    fn is_font(self) -> bool {
        matches!(self, Self::TrueType | Self::OpenType)
    }
}

/// A validated prepared asset. Fonts have zero width and height.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedAsset {
    /// Authoritative normalized type, never the original raster's declared type.
    pub content_type: &'static str,
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// Sanitized worker failures. No decoder, sanitizer, path or process text is exposed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AssetWorkerError {
    InputTooLarge,
    Unavailable,
    TimedOut,
    OutputTooLarge,
    Rejected,
    Protocol,
}

impl AssetWorkerError {
    pub fn message(self) -> &'static str {
        match self {
            Self::InputTooLarge => "Theme asset exceeds its encoded input limit.",
            Self::Unavailable => "Theme asset worker is unavailable.",
            Self::TimedOut => "Theme asset worker did not finish in time.",
            Self::OutputTooLarge => "Theme asset worker output exceeds its limit.",
            Self::Rejected => "Theme asset worker rejected the asset.",
            Self::Protocol => "Theme asset worker returned an invalid response.",
        }
    }
}

impl std::fmt::Display for AssetWorkerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

impl std::error::Error for AssetWorkerError {}

/// Prepare one asset in a child copy of the current application binary.
///
/// The input cap is checked before spawning. The child is killed and reaped on every timeout,
/// oversize, I/O or protocol failure before an error is returned. No partial bytes are returned.
pub async fn prepare_asset(
    kind: AssetKind,
    bytes: &[u8],
) -> Result<PreparedAsset, AssetWorkerError> {
    if bytes.len() > kind.input_limit() {
        return Err(AssetWorkerError::InputTooLarge);
    }
    let executable = std::env::current_exe().map_err(|_| AssetWorkerError::Unavailable)?;
    prepare_asset_at(kind, bytes, &executable, WORKER_TIMEOUT).await
}

async fn prepare_asset_at(
    kind: AssetKind,
    bytes: &[u8],
    executable: &std::path::Path,
    deadline: Duration,
) -> Result<PreparedAsset, AssetWorkerError> {
    let mut child = Command::new(executable)
        .arg(WORKER_FLAG)
        .arg(kind.argv())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| AssetWorkerError::Unavailable)?;

    let mut stdin = match child.stdin.take() {
        Some(stdin) => stdin,
        None => {
            reap(&mut child).await;
            return Err(AssetWorkerError::Unavailable);
        }
    };
    let stdout = match child.stdout.take() {
        Some(stdout) => stdout,
        None => {
            reap(&mut child).await;
            return Err(AssetWorkerError::Unavailable);
        }
    };

    let response_limit = HEADER_LEN + kind.output_limit();
    let exchange = async {
        let write = async move {
            stdin.write_all(bytes).await.map_err(|_| RunError::Io)?;
            stdin.shutdown().await.map_err(|_| RunError::Io)?;
            // Closing the pipe delivers EOF to the worker's bounded read-to-end.
            drop(stdin);
            Ok::<(), RunError>(())
        };
        let read = async move {
            let mut response = Vec::new();
            stdout
                .take(response_limit as u64 + 1)
                .read_to_end(&mut response)
                .await.map_err(|_| RunError::Io)?;
            if response.len() > response_limit {
                return Err(RunError::TooLarge);
            }
            Ok::<Vec<u8>, RunError>(response)
        };
        let ((), response) = tokio::try_join!(write, read)?;
        let status = child.wait().await.map_err(|_| RunError::Io)?;
        Ok((response, status))
    };

    match tokio::time::timeout(deadline, exchange).await {
        Ok(Ok((response, status))) => {
            if !status.success() {
                return Err(AssetWorkerError::Rejected);
            }
            parse_response(kind, &response)
        }
        Ok(Err(RunError::TooLarge)) => {
            reap(&mut child).await;
            Err(AssetWorkerError::OutputTooLarge)
        }
        Ok(Err(RunError::Io)) => {
            reap(&mut child).await;
            Err(AssetWorkerError::Rejected)
        }
        Err(_) => {
            reap(&mut child).await;
            Err(AssetWorkerError::TimedOut)
        }
    }
}

enum RunError {
    Io,
    TooLarge,
}

async fn reap(child: &mut tokio::process::Child) {
    let _ = child.start_kill();
    let _ = child.wait().await;
}

fn parse_response(kind: AssetKind, response: &[u8]) -> Result<PreparedAsset, AssetWorkerError> {
    if response.len() < HEADER_LEN
        || response[0..4] != MAGIC
        || response[4] != VERSION
        || response[5] != kind.code()
    {
        return Err(AssetWorkerError::Protocol);
    }
    let width = u32::from_be_bytes(response[6..10].try_into().expect("fixed header"));
    let height = u32::from_be_bytes(response[10..14].try_into().expect("fixed header"));
    let length = u32::from_be_bytes(response[14..18].try_into().expect("fixed header")) as usize;
    if length > kind.output_limit() || response.len() != HEADER_LEN + length {
        return Err(AssetWorkerError::Protocol);
    }
    let payload = &response[HEADER_LEN..];
    if kind.is_font() {
        if width != 0 || height != 0 {
            return Err(AssetWorkerError::Protocol);
        }
        let magic = match kind {
            AssetKind::TrueType => [0x00, 0x01, 0x00, 0x00],
            AssetKind::OpenType => *b"OTTO",
            _ => unreachable!(),
        };
        if !payload.starts_with(&magic) {
            return Err(AssetWorkerError::Protocol);
        }
    } else {
        if width == 0
            || height == 0
            || width > theme_image::MAX_DIMENSION
            || height > theme_image::MAX_DIMENSION
        {
            return Err(AssetWorkerError::Protocol);
        }
        if u64::from(width) * u64::from(height) > theme_image::MAX_PIXELS {
            return Err(AssetWorkerError::Protocol);
        }
        if !payload.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]) {
            return Err(AssetWorkerError::Protocol);
        }
    }
    Ok(PreparedAsset {
        content_type: match kind {
            AssetKind::TrueType => "font/ttf",
            AssetKind::OpenType => "font/otf",
            _ => "image/png",
        },
        bytes: payload.to_vec(),
        width,
        height,
    })
}

/// Run the hidden worker gate when its exact argv is present.
///
/// Returns `None` for normal application arguments. A present but malformed gate returns a
/// nonzero exit code without reading stdin or initializing the GUI.
pub fn run_worker_if_requested() -> Option<i32> {
    let mut args = std::env::args_os();
    let _executable = args.next();
    let first = args.next()?;
    if first != OsStr::new(WORKER_FLAG) {
        return None;
    }
    let rest: Vec<_> = args.collect();
    if rest.len() != 1 {
        return Some(worker_error("theme asset worker: invalid arguments", 2));
    }
    let Some(kind) = rest[0].to_str().and_then(AssetKind::from_argv) else {
        return Some(worker_error("theme asset worker: invalid arguments", 2));
    };
    Some(run_worker(kind))
}

fn run_worker(kind: AssetKind) -> i32 {
    let limit = kind.input_limit();
    let mut input = Vec::new();
    let read = io::stdin()
        .lock()
        .take(limit as u64 + 1)
        .read_to_end(&mut input);
    if read.is_err() || input.len() > limit {
        return worker_error("theme asset worker: input rejected", 1);
    }

    match kind {
        AssetKind::Png => match theme_image::prepare_theme_image(&input, ThemeImageKind::Png) {
            Ok(prepared) => write_response(kind, prepared.png, prepared.width, prepared.height),
            Err(_) => worker_error("theme asset worker: image rejected", 1),
        },
        AssetKind::Jpeg => match theme_image::prepare_theme_image(&input, ThemeImageKind::Jpeg) {
            Ok(prepared) => write_response(kind, prepared.png, prepared.width, prepared.height),
            Err(_) => worker_error("theme asset worker: image rejected", 1),
        },
        AssetKind::Webp => match theme_image::prepare_theme_image(&input, ThemeImageKind::Webp) {
            Ok(prepared) => write_response(kind, prepared.png, prepared.width, prepared.height),
            Err(_) => worker_error("theme asset worker: image rejected", 1),
        },
        AssetKind::TrueType => match theme_font::prepare_theme_font(&input, ThemeFontKind::TrueType) {
            Ok(prepared) => write_response(kind, prepared.sfnt, 0, 0),
            Err(_) => worker_error("theme asset worker: font rejected", 1),
        },
        AssetKind::OpenType => match theme_font::prepare_theme_font(&input, ThemeFontKind::OpenType) {
            Ok(prepared) => write_response(kind, prepared.sfnt, 0, 0),
            Err(_) => worker_error("theme asset worker: font rejected", 1),
        },
    }
}

fn write_response(kind: AssetKind, bytes: Vec<u8>, width: u32, height: u32) -> i32 {
    let Ok(length) = u32::try_from(bytes.len()) else {
        return worker_error("theme asset worker: output rejected", 1);
    };
    let mut header = [0u8; HEADER_LEN];
    header[0..4].copy_from_slice(&MAGIC);
    header[4] = VERSION;
    header[5] = kind.code();
    header[6..10].copy_from_slice(&width.to_be_bytes());
    header[10..14].copy_from_slice(&height.to_be_bytes());
    header[14..18].copy_from_slice(&length.to_be_bytes());

    let mut stdout = io::stdout().lock();
    if stdout
        .write_all(&header)
        .and_then(|_| stdout.write_all(&bytes))
        .and_then(|_| stdout.flush())
        .is_err()
    {
        return 1;
    }
    0
}

fn worker_error(message: &'static str, code: i32) -> i32 {
    let _ = io::stderr().write_all(message.as_bytes());
    let _ = io::stderr().write_all(b"\n");
    code
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_truncated_and_forged_headers() {
        let valid = response(AssetKind::Png, 2, 2, b"\x89PNG\r\n\x1a\n");
        assert_eq!(parse_response(AssetKind::Png, &valid).unwrap().content_type, "image/png");
        for kind in [AssetKind::Jpeg, AssetKind::Webp] {
            let normalized = response(kind, 2, 2, b"\x89PNG\r\n\x1a\n");
            assert_eq!(parse_response(kind, &normalized).unwrap().content_type, "image/png");
        }
        for end in [0, 1, 4, 5, 6, 10, 14, 17, valid.len() - 1] {
            assert_eq!(
                parse_response(AssetKind::Png, &valid[..end]),
                Err(AssetWorkerError::Protocol)
            );
        }
        let mut forged = valid.clone();
        forged[0] = b'X';
        assert_eq!(parse_response(AssetKind::Png, &forged), Err(AssetWorkerError::Protocol));
        let mut forged = valid.clone();
        forged[4] = 2;
        assert_eq!(parse_response(AssetKind::Png, &forged), Err(AssetWorkerError::Protocol));
        let mut forged = valid.clone();
        forged[5] = AssetKind::Jpeg.code();
        assert_eq!(parse_response(AssetKind::Png, &forged), Err(AssetWorkerError::Protocol));
        let mut forged = valid.clone();
        forged[HEADER_LEN] = 0;
        assert_eq!(parse_response(AssetKind::Png, &forged), Err(AssetWorkerError::Protocol));
    }

    #[test]
    fn rejects_oversize_and_bad_dimensions() {
        let mut forged = response(AssetKind::Png, 2, 2, b"\x89PNG\r\n\x1a\n");
        forged[14..18].copy_from_slice(&(IMAGE_OUTPUT_LIMIT as u32 + 1).to_be_bytes());
        assert_eq!(parse_response(AssetKind::Png, &forged), Err(AssetWorkerError::Protocol));

        for (width, height) in [(0, 2), (2, 0), (theme_image::MAX_DIMENSION + 1, 1), (3000, 3000)] {
            let forged = response(AssetKind::Png, width, height, b"\x89PNG\r\n\x1a\n");
            assert_eq!(parse_response(AssetKind::Png, &forged), Err(AssetWorkerError::Protocol));
        }

        let forged = response(AssetKind::TrueType, 1, 0, b"\x00\x01\x00\x00");
        assert_eq!(parse_response(AssetKind::TrueType, &forged), Err(AssetWorkerError::Protocol));
    }

    fn response(kind: AssetKind, width: u32, height: u32, payload: &[u8]) -> Vec<u8> {
        let mut out = [0u8; HEADER_LEN].to_vec();
        out[0..4].copy_from_slice(&MAGIC);
        out[4] = VERSION;
        out[5] = kind.code();
        out[6..10].copy_from_slice(&width.to_be_bytes());
        out[10..14].copy_from_slice(&height.to_be_bytes());
        out[14..18].copy_from_slice(&(payload.len() as u32).to_be_bytes());
        out.extend_from_slice(payload);
        out
    }

    fn fixture_directory() -> std::path::PathBuf {
        let directory = std::env::temp_dir().join(format!(
            "zdeck-theme-worker-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()
        ));
        std::fs::create_dir_all(&directory).unwrap();
        directory
    }

    fn compile_fixture(directory: &std::path::Path, code: &str) -> std::path::PathBuf {
        let source = directory.join("fixture.rs");
        let executable = directory.join(if cfg!(windows) { "fixture.exe" } else { "fixture" });
        std::fs::write(&source, code).unwrap();
        let compiled = std::process::Command::new("rustc")
            .arg("--edition=2021").arg("-o").arg(&executable).arg(&source).output().unwrap();
        assert!(compiled.status.success(), "{}", String::from_utf8_lossy(&compiled.stderr));
        executable
    }

    #[tokio::test]
    async fn parent_closes_stdin_and_accepts_a_completed_response() {
        let directory = fixture_directory();
        let png = include_bytes!("../../crates/zdeck-plugin-host/src/theme_image_fixtures/tiny.png");
        let packet = response(AssetKind::Png, 2, 2, png);
        let executable = compile_fixture(&directory, &format!(
            "use std::io::{{Read, Write}}; fn main() {{ let mut input = Vec::new(); std::io::stdin().read_to_end(&mut input).unwrap(); assert_eq!(input, b\"x\"); std::io::stdout().write_all(&{:?}).unwrap(); }}", packet
        ));
        let asset = prepare_asset_at(AssetKind::Png, b"x", &executable, Duration::from_secs(5)).await.unwrap();
        assert_eq!(asset.bytes, png);
        assert_eq!((asset.width, asset.height, asset.content_type), (2, 2, "image/png"));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn oversize_stdout_cancels_a_blocked_stdin_write() {
        let directory = fixture_directory();
        let executable = compile_fixture(&directory, &format!(
            "use std::io::{{Read, Write}}; fn main() {{ std::io::copy(&mut std::io::repeat(0).take({}), &mut std::io::stdout()).unwrap(); std::io::stdout().flush().unwrap(); std::thread::sleep(std::time::Duration::from_secs(10)); }}", HEADER_LEN + FONT_OUTPUT_LIMIT + 1
        ));
        let input = vec![0; FONT_INPUT_LIMIT];
        let result = prepare_asset_at(AssetKind::TrueType, &input, &executable, Duration::from_secs(5)).await;
        // Closing oversized stdout can also break stdin first; neither path may wait for the deadline.
        assert!(matches!(result, Err(AssetWorkerError::OutputTooLarge | AssetWorkerError::Rejected)), "{result:?}");
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[tokio::test]
    async fn timeout_kills_and_reaps_the_fixture_before_returning() {
        let directory = fixture_directory();
        let marker = directory.join("finished");
        let executable = compile_fixture(&directory, &format!(
            "fn main() {{ std::thread::sleep(std::time::Duration::from_secs(2)); let _ = std::fs::write({:?}, b\"finished\"); }}", marker
        ));
        let started = std::time::Instant::now();
        let result = prepare_asset_at(
            AssetKind::Png,
            b"x",
            &executable,
            Duration::from_millis(100),
        )
        .await;
        assert_eq!(result, Err(AssetWorkerError::TimedOut));
        assert!(started.elapsed() < Duration::from_secs(2));
        std::thread::sleep(Duration::from_millis(2250));
        assert!(!marker.exists());
        let _ = std::fs::remove_dir_all(&directory);
    }
}
