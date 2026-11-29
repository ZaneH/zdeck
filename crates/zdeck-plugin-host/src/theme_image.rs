//! Bounded preparation of a static theme raster into a canonical PNG.
//!
//! This boundary accepts only PNG, JPEG or WebP bytes whose detected container matches the
//! caller's declared kind, fully decodes them under fixed limits, and emits new RGBA8 PNG bytes.
//! The original bytes are never returned or used as a fallback, and decoder metadata (ICC, EXIF,
//! XMP, IPTC, PNG text) is discarded.
//!
//! **Not yet wired to hostile imports.** Nothing in the host accepts untrusted theme images
//! through this module yet. `ImageDecoder`'s `max_alloc` is explicitly best effort and several
//! backends ignore it, so this is not a hard process-memory cap, crash containment or timeout
//! boundary. Enabling hostile asset imports still requires a separately verified resource
//! boundary (see the theme asset research report).
use std::io::{self, Cursor, Write};

use image::codecs::jpeg::JpegDecoder;
use image::codecs::png::{PngDecoder, PngEncoder};
use image::codecs::webp::WebPDecoder;
use image::error::{ImageError, LimitErrorKind};
use image::{ColorType, ExtendedColorType, ImageDecoder, ImageEncoder, Limits};

pub const MAX_ENCODED_BYTES: usize = 8 * 1024 * 1024;
pub const MAX_DIMENSION: u32 = 4096;
pub const MAX_PIXELS: u64 = 4_194_304;
pub const MAX_DECODER_BYTES: u64 = 64 * 1024 * 1024;
pub const MAX_OUTPUT_BYTES: usize = 32 * 1024 * 1024;

/// The static raster kind a caller declares for the encoded bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeImageKind {
    Png,
    Jpeg,
    Webp,
}

/// A newly encoded, metadata-free RGBA8 PNG.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreparedImage {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// Sanitized failures: no source paths, decoder messages or byte offsets are exposed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThemeImageError {
    EncodedTooLarge,
    UnsupportedFormat,
    FormatMismatch,
    InvalidImage,
    AnimatedImage,
    InvalidDimensions,
    DimensionsTooLarge,
    PixelLimitExceeded,
    DecoderOutputTooLarge,
    AllocationFailed,
    OutputTooLarge,
}

impl ThemeImageError {
    pub fn message(self) -> &'static str {
        match self {
            Self::EncodedTooLarge => "Theme image exceeds the 8 MiB encoded limit.",
            Self::UnsupportedFormat => "Theme images must be PNG, JPEG or WebP.",
            Self::FormatMismatch => "Theme image content does not match its declared format.",
            Self::InvalidImage => "Theme image could not be decoded.",
            Self::AnimatedImage => "Animated theme images are not supported.",
            Self::InvalidDimensions => "Theme image must have nonzero width and height.",
            Self::DimensionsTooLarge => "Theme image exceeds the 4096 pixel axis limit.",
            Self::PixelLimitExceeded => "Theme image exceeds the 4194304 pixel limit.",
            Self::DecoderOutputTooLarge => "Theme image decoded data exceeds the 64 MiB limit.",
            Self::AllocationFailed => "Theme image memory could not be reserved.",
            Self::OutputTooLarge => "Prepared theme image exceeds the 32 MiB limit.",
        }
    }
}

impl std::fmt::Display for ThemeImageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.message())
    }
}

impl std::error::Error for ThemeImageError {}

/// Fully decodes one declared static raster and returns canonical RGBA8 PNG bytes.
///
/// 16-bit channels keep their high 8 bits; no color-management transform is applied. Pixel
/// orientation metadata is not read or applied.
pub fn prepare_theme_image(
    encoded: &[u8],
    declared: ThemeImageKind,
) -> Result<PreparedImage, ThemeImageError> {
    if encoded.len() > MAX_ENCODED_BYTES {
        return Err(ThemeImageError::EncodedTooLarge);
    }
    let detected = detect(encoded).ok_or(ThemeImageError::UnsupportedFormat)?;
    if detected != declared {
        return Err(ThemeImageError::FormatMismatch);
    }

    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_DIMENSION);
    limits.max_image_height = Some(MAX_DIMENSION);
    limits.max_alloc = Some(MAX_DECODER_BYTES);
    let source = Cursor::new(encoded);
    let decoder: Box<dyn ImageDecoder> = match detected {
        ThemeImageKind::Png => {
            // Limits are installed with the constructor, before the PNG header is parsed.
            let decoder = PngDecoder::with_limits(source, limits).map_err(map_decoder_error)?;
            if decoder.is_apng().map_err(map_decoder_error)? {
                return Err(ThemeImageError::AnimatedImage);
            }
            Box::new(decoder)
        }
        ThemeImageKind::Jpeg => {
            let mut decoder = JpegDecoder::new(source).map_err(map_decoder_error)?;
            decoder.set_limits(limits).map_err(map_decoder_error)?;
            Box::new(decoder)
        }
        ThemeImageKind::Webp => {
            let mut decoder = WebPDecoder::new(source).map_err(map_decoder_error)?;
            if decoder.has_animation() {
                return Err(ThemeImageError::AnimatedImage);
            }
            // The image wrapper does not forward a whole-decoder allocation budget to WebP.
            decoder.set_limits(limits).map_err(map_decoder_error)?;
            Box::new(decoder)
        }
    };

    let (width, height) = decoder.dimensions();
    check_dimensions(width, height)?;
    let color = decoder.color_type();

    let decoded_len = decoder.total_bytes();
    if decoded_len > MAX_DECODER_BYTES {
        return Err(ThemeImageError::DecoderOutputTooLarge);
    }
    let decoded_len = usize::try_from(decoded_len)
        .map_err(|_| ThemeImageError::DecoderOutputTooLarge)?;
    let mut decoded = zeroed(decoded_len)?;
    decoder.read_image(&mut decoded).map_err(map_decoder_error)?;

    let pixels = usize::try_from(u64::from(width) * u64::from(height))
        .map_err(|_| ThemeImageError::PixelLimitExceeded)?;
    let rgba = to_rgba8(&decoded, color, pixels)?;
    encode_png(&rgba, width, height)
}

fn detect(bytes: &[u8]) -> Option<ThemeImageKind> {
    const PNG: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
    if bytes.starts_with(&PNG) {
        Some(ThemeImageKind::Png)
    } else if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some(ThemeImageKind::Jpeg)
    } else if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        Some(ThemeImageKind::Webp)
    } else {
        None
    }
}

fn check_dimensions(width: u32, height: u32) -> Result<(), ThemeImageError> {
    if width == 0 || height == 0 {
        return Err(ThemeImageError::InvalidDimensions);
    }
    if width > MAX_DIMENSION || height > MAX_DIMENSION {
        return Err(ThemeImageError::DimensionsTooLarge);
    }
    let pixels = u64::from(width)
        .checked_mul(u64::from(height))
        .ok_or(ThemeImageError::PixelLimitExceeded)?;
    if pixels > MAX_PIXELS {
        return Err(ThemeImageError::PixelLimitExceeded);
    }
    Ok(())
}

fn map_decoder_error(error: ImageError) -> ThemeImageError {
    match error {
        ImageError::Limits(limit) => match limit.kind() {
            LimitErrorKind::DimensionError => ThemeImageError::DimensionsTooLarge,
            LimitErrorKind::InsufficientMemory => ThemeImageError::DecoderOutputTooLarge,
            _ => ThemeImageError::InvalidImage,
        },
        _ => ThemeImageError::InvalidImage,
    }
}

fn zeroed(len: usize) -> Result<Vec<u8>, ThemeImageError> {
    let mut bytes = Vec::new();
    bytes
        .try_reserve_exact(len)
        .map_err(|_| ThemeImageError::AllocationFailed)?;
    bytes.resize(len, 0);
    Ok(bytes)
}

fn to_rgba8(
    source: &[u8],
    color: ColorType,
    pixels: usize,
) -> Result<Vec<u8>, ThemeImageError> {
    let len = pixels
        .checked_mul(4)
        .ok_or(ThemeImageError::DecoderOutputTooLarge)?;
    let mut rgba = zeroed(len)?;
    // 16-bit policy: keep the high byte and drop the low byte.
    let (channels, wide) = match color {
        ColorType::L8 => (1, false),
        ColorType::La8 => (2, false),
        ColorType::Rgb8 => (3, false),
        ColorType::Rgba8 => (4, false),
        ColorType::L16 => (1, true),
        ColorType::La16 => (2, true),
        ColorType::Rgb16 => (3, true),
        ColorType::Rgba16 => (4, true),
        _ => return Err(ThemeImageError::InvalidImage),
    };
    let stride = channels * if wide { 2 } else { 1 };
    if pixels.checked_mul(stride) != Some(source.len()) {
        return Err(ThemeImageError::InvalidImage);
    }
    for (pixel, target) in source.chunks_exact(stride).zip(rgba.chunks_exact_mut(4)) {
        let sample = |channel: usize| {
            if wide {
                (u16::from_ne_bytes([pixel[channel * 2], pixel[channel * 2 + 1]]) >> 8) as u8
            } else {
                pixel[channel]
            }
        };
        let (r, g, b, a) = match channels {
            1 => (sample(0), sample(0), sample(0), 255),
            2 => (sample(0), sample(0), sample(0), sample(1)),
            3 => (sample(0), sample(1), sample(2), 255),
            _ => (sample(0), sample(1), sample(2), sample(3)),
        };
        target.copy_from_slice(&[r, g, b, a]);
    }
    Ok(rgba)
}

fn encode_png(rgba: &[u8], width: u32, height: u32) -> Result<PreparedImage, ThemeImageError> {
    let mut writer = BoundedWriter::new(MAX_OUTPUT_BYTES);
    let encoded = PngEncoder::new(&mut writer).write_image(
        rgba,
        width,
        height,
        ExtendedColorType::Rgba8,
    );
    if encoded.is_err() {
        return Err(if writer.over_limit {
            ThemeImageError::OutputTooLarge
        } else {
            ThemeImageError::InvalidImage
        });
    }
    let png = writer.into_inner();
    Ok(PreparedImage { png, width, height })
}

/// A `Write` sink that rejects any write beyond a fixed byte ceiling before it is stored.
struct BoundedWriter {
    bytes: Vec<u8>,
    limit: usize,
    over_limit: bool,
}

impl BoundedWriter {
    fn new(limit: usize) -> Self {
        Self {
            bytes: Vec::new(),
            limit,
            over_limit: false,
        }
    }

    fn into_inner(self) -> Vec<u8> {
        self.bytes
    }

    fn reserve_write(&self, additional: usize) -> io::Result<()> {
        let end = self
            .bytes
            .len()
            .checked_add(additional)
            .ok_or_else(|| io::Error::other("theme image output overflow"))?;
        if end > self.limit {
            return Err(io::Error::other("theme image output limit"));
        }
        Ok(())
    }
}

impl Write for BoundedWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if let Err(error) = self.reserve_write(buf.len()) {
            self.over_limit = true;
            return Err(error);
        }
        self.bytes.try_reserve(buf.len())
            .map_err(|_| io::Error::other("theme image output allocation failed"))?;
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    //! Fixtures: `tiny.png`, `tiny.jpg` and `tiny.webp` were generated by the theme asset
    //! research probe (`/tmp/zdeck-assets-research/probe/src/main.rs`) from a 2x2 transparent
    //! RGBA image encoded by `image 0.25.10` (JPEG from `to_rgb8()`). `animated.webp` was
    //! generated with `img2webp -loop 0 -d 100 frame_a.png frame_b.png -o animated.webp`, where
    //! the two 2x2 RGBA PNG frames (red and blue) came from Pillow 13.0.0. Synthetic PNGs below
    //! are assembled in-test from valid chunks (CRC via `crc32fast`).
    use super::*;

    const TINY_PNG: &[u8] = include_bytes!("theme_image_fixtures/tiny.png");
    const TINY_JPEG: &[u8] = include_bytes!("theme_image_fixtures/tiny.jpg");
    const TINY_WEBP: &[u8] = include_bytes!("theme_image_fixtures/tiny.webp");
    const ANIMATED_WEBP: &[u8] = include_bytes!("theme_image_fixtures/animated.webp");

    #[test]
    fn jpeg_and_webp_header_limits_reject_before_pixel_decode() {
        for (width, height, expected) in [
            (4097_u32, 1_u32, ThemeImageError::DimensionsTooLarge),
            (4096, 1025, ThemeImageError::PixelLimitExceeded),
        ] {
            let mut jpeg = TINY_JPEG.to_vec();
            let frame = jpeg.windows(2).position(|bytes| bytes == [0xff, 0xc0]).unwrap();
            jpeg[frame + 5..frame + 7].copy_from_slice(&(height as u16).to_be_bytes());
            jpeg[frame + 7..frame + 9].copy_from_slice(&(width as u16).to_be_bytes());
            assert_eq!(prepare_theme_image(&jpeg, ThemeImageKind::Jpeg), Err(expected));

            let mut webp = TINY_WEBP.to_vec();
            let data = webp.windows(4).position(|bytes| bytes == b"VP8L").unwrap() + 8;
            assert_eq!(webp[data], 0x2f);
            let header = u32::from_le_bytes(webp[data + 1..data + 5].try_into().unwrap());
            let sized = (header & 0xf0000000) | (width - 1) | ((height - 1) << 14);
            webp[data + 1..data + 5].copy_from_slice(&sized.to_le_bytes());
            assert_eq!(prepare_theme_image(&webp, ThemeImageKind::Webp), Err(expected));
        }
    }

    fn decode_rgba(bytes: &[u8]) -> (u32, u32, Vec<u8>) {
        let decoder = PngDecoder::new(Cursor::new(bytes)).unwrap();
        let (width, height) = decoder.dimensions();
        assert_eq!(decoder.color_type(), ColorType::Rgba8);
        let mut data = vec![0; decoder.total_bytes() as usize];
        decoder.read_image(&mut data).unwrap();
        (width, height, data)
    }

    fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let mut crc = crc32fast::Hasher::new();
        crc.update(kind);
        crc.update(data);
        out.extend_from_slice(&crc.finalize().to_be_bytes());
        out
    }

    fn ihdr(width: u32, height: u32) -> Vec<u8> {
        let mut data = Vec::new();
        data.extend_from_slice(&width.to_be_bytes());
        data.extend_from_slice(&height.to_be_bytes());
        data.extend_from_slice(&[8, 6, 0, 0, 0]);
        chunk(b"IHDR", &data)
    }

    /// A header-only PNG (empty IDAT) with valid CRCs, used to reach policy checks without pixel work.
    fn header_png(width: u32, height: u32) -> Vec<u8> {
        let mut out = vec![0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];
        out.extend_from_slice(&ihdr(width, height));
        out.extend_from_slice(&chunk(b"IDAT", &[]));
        out.extend_from_slice(&chunk(b"IEND", &[]));
        out
    }

    fn png_with_chunk_before_idat(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        // tiny.png: signature + IHDR (8 + 25 bytes), then IDAT.
        let split = 8 + 25;
        let mut out = TINY_PNG[..split].to_vec();
        out.extend_from_slice(&chunk(kind, data));
        out.extend_from_slice(&TINY_PNG[split..]);
        out
    }

    fn chunk_types(bytes: &[u8]) -> Vec<[u8; 4]> {
        let mut types = Vec::new();
        let mut at = 8;
        while at + 8 <= bytes.len() {
            let len = u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
            types.push(bytes[at + 4..at + 8].try_into().unwrap());
            at += 12 + len;
        }
        types
    }

    #[test]
    fn accepts_static_png_jpeg_and_webp() {
        for (bytes, kind) in [
            (TINY_PNG, ThemeImageKind::Png),
            (TINY_JPEG, ThemeImageKind::Jpeg),
            (TINY_WEBP, ThemeImageKind::Webp),
        ] {
            let prepared = prepare_theme_image(bytes, kind).unwrap();
            assert_eq!((prepared.width, prepared.height), (2, 2));
            assert!(prepared.png.starts_with(&[0x89, 0x50, 0x4E, 0x47]));
            // A PNG may re-encode byte-identically; the encoder output is still new bytes.
            if kind != ThemeImageKind::Png {
                assert_ne!(prepared.png, bytes);
            }
            let (width, height, _) = decode_rgba(&prepared.png);
            assert_eq!((width, height), (2, 2));
            assert_eq!(chunk_types(&prepared.png), [*b"IHDR", *b"IDAT", *b"IEND"]);
        }
    }

    #[test]
    fn canonical_png_preserves_rgba_pixels_and_alpha() {
        let pixels = [255, 0, 0, 128, 0, 255, 0, 0, 0, 0, 255, 64, 9, 8, 7, 255];
        let mut source = Vec::new();
        PngEncoder::new(&mut source)
            .write_image(&pixels, 2, 2, ExtendedColorType::Rgba8)
            .unwrap();
        let prepared = prepare_theme_image(&source, ThemeImageKind::Png).unwrap();
        let (_, _, output) = decode_rgba(&prepared.png);
        assert_eq!(output, pixels);
    }

    #[test]
    fn sixteen_bit_channels_keep_their_high_byte() {
        let pixels: [u16; 4] = [u16::MAX, 0x1234, 0x00FF, 0x8001];
        let bytes: Vec<u8> = pixels.iter().flat_map(|value| value.to_ne_bytes()).collect();
        let mut source = Vec::new();
        PngEncoder::new(&mut source)
            .write_image(&bytes, 1, 1, ExtendedColorType::Rgba16)
            .unwrap();
        let prepared = prepare_theme_image(&source, ThemeImageKind::Png).unwrap();
        let (_, _, output) = decode_rgba(&prepared.png);
        assert_eq!(output, [0xFF, 0x12, 0x00, 0x80]);
    }

    #[test]
    fn detected_format_must_match_declared_kind() {
        assert_eq!(
            prepare_theme_image(TINY_PNG, ThemeImageKind::Jpeg),
            Err(ThemeImageError::FormatMismatch)
        );
        assert_eq!(
            prepare_theme_image(TINY_JPEG, ThemeImageKind::Png),
            Err(ThemeImageError::FormatMismatch)
        );
        assert_eq!(
            prepare_theme_image(TINY_WEBP, ThemeImageKind::Png),
            Err(ThemeImageError::FormatMismatch)
        );
    }

    #[test]
    fn rejects_other_formats_and_invalid_or_truncated_bytes() {
        for bytes in [
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>".as_slice(),
            b"GIF89a\x01\x00\x01\x00\x00\x00\x00;".as_slice(),
            b"\0\0\0\x20ftypavif".as_slice(),
            b"".as_slice(),
        ] {
            assert_eq!(
                prepare_theme_image(bytes, ThemeImageKind::Png),
                Err(ThemeImageError::UnsupportedFormat)
            );
        }
        assert_eq!(
            prepare_theme_image(&TINY_PNG[..40], ThemeImageKind::Png),
            Err(ThemeImageError::InvalidImage)
        );
        assert_eq!(
            prepare_theme_image(&TINY_JPEG[..TINY_JPEG.len() / 2], ThemeImageKind::Jpeg),
            Err(ThemeImageError::InvalidImage)
        );
        assert_eq!(
            prepare_theme_image(&TINY_WEBP[..TINY_WEBP.len() / 2], ThemeImageKind::Webp),
            Err(ThemeImageError::InvalidImage)
        );
    }

    #[test]
    fn rejects_encoded_input_over_cap_before_detection() {
        let oversized = vec![0x89; MAX_ENCODED_BYTES + 1];
        assert_eq!(
            prepare_theme_image(&oversized, ThemeImageKind::Png),
            Err(ThemeImageError::EncodedTooLarge)
        );
    }

    #[test]
    fn dimension_policy_rejects_zero_axis_and_pixels() {
        assert_eq!(
            check_dimensions(0, 10),
            Err(ThemeImageError::InvalidDimensions)
        );
        assert_eq!(
            check_dimensions(10, 0),
            Err(ThemeImageError::InvalidDimensions)
        );
        assert_eq!(
            check_dimensions(MAX_DIMENSION + 1, 1),
            Err(ThemeImageError::DimensionsTooLarge)
        );
        assert_eq!(
            check_dimensions(3000, 3000),
            Err(ThemeImageError::PixelLimitExceeded)
        );
        assert_eq!(check_dimensions(2048, 2048), Ok(()));
    }

    #[test]
    fn rejects_over_axis_limit_from_valid_header_before_decode() {
        assert_eq!(
            prepare_theme_image(&header_png(MAX_DIMENSION + 1, 1), ThemeImageKind::Png),
            Err(ThemeImageError::DimensionsTooLarge)
        );
    }

    #[test]
    fn rejects_over_pixel_limit_from_valid_header_before_decode() {
        assert_eq!(
            prepare_theme_image(&header_png(3000, 3000), ThemeImageKind::Png),
            Err(ThemeImageError::PixelLimitExceeded)
        );
    }

    #[test]
    fn rejects_apng_and_animated_webp() {
        let mut actl = 1u32.to_be_bytes().to_vec();
        actl.extend_from_slice(&0u32.to_be_bytes());
        let apng = png_with_chunk_before_idat(b"acTL", &actl);
        assert_eq!(
            prepare_theme_image(&apng, ThemeImageKind::Png),
            Err(ThemeImageError::AnimatedImage)
        );
        assert_eq!(
            prepare_theme_image(ANIMATED_WEBP, ThemeImageKind::Webp),
            Err(ThemeImageError::AnimatedImage)
        );
    }

    #[test]
    fn strips_png_text_metadata() {
        let text = png_with_chunk_before_idat(b"tEXt", b"Comment\0zdeck-secret-marker");
        let prepared = prepare_theme_image(&text, ThemeImageKind::Png).unwrap();
        assert!(!prepared
            .png
            .windows(b"zdeck-secret-marker".len())
            .any(|window| window == b"zdeck-secret-marker"));
        assert_eq!(chunk_types(&prepared.png), [*b"IHDR", *b"IDAT", *b"IEND"]);
    }

    #[test]
    fn bounded_writer_enforces_cap_and_checked_overflow() {
        let mut writer = BoundedWriter::new(4);
        writer.write_all(&[1, 2, 3, 4]).unwrap();
        assert!(writer.write_all(&[5]).is_err());
        assert!(writer.over_limit);
        assert_eq!(writer.into_inner(), [1, 2, 3, 4]);

        let overflow = BoundedWriter {
            bytes: vec![0],
            limit: usize::MAX,
            over_limit: false,
        };
        assert!(overflow.reserve_write(usize::MAX).is_err());
    }
}
