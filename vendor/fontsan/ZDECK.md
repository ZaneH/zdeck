# Pinned fontsan / OpenType Sanitizer integration

This is the published **fontsan 0.7.0** Rust wrapper (Servo, BSD-3-Clause),
with its vendored **OpenType Sanitizer updated from 9.2.0 to 9.3.0**.
It is a zDeck-maintained source snapshot, not an upstream 9.3 release of fontsan.

- Wrapper: https://github.com/servo/fontsan/tree/04d3e6cc12893731bb916ece3afe3bf93cb8089e
- OTS: https://github.com/khaledhosny/ots/tree/884861e0103b41d7e9845fdaf9fd1e3c12819103
- OTS release archive: https://codeload.github.com/khaledhosny/ots/tar.gz/refs/tags/v9.3.0
- Release archive SHA-256: `9a961781fee181f1cdf2d91bf822a820b8957ffc8ce37f57139eddc43311ad22`

## Local changes

1. Replace `src/deps/ots/src`, `src/deps/ots/include` and `src/deps/ots/LICENSE`
   with those exact directories/files from the pinned OTS release. No sanitizer
   source modifications, passthrough policy overrides or wrapper ABI changes.
2. Update `OTS_TAG` in the upstream dependency-update script to `v9.3.0`.
3. Omit the published crate's lockfile and Cargo registry metadata; the application
   workspace lockfile is authoritative. All build sources, upstream examples,
   smoke-test font and their licenses are retained.

zDeck selects `default-features = false`, `libz-rs` and `wuff`. The upstream build
requires a WOFF2 backend even though zDeck's acceptance boundary must reject all
WOFF/WOFF2/collections **before** calling OTS. Linking a decoder is not permission
for a first-party or third-party compressed-font exception.

## Maintenance and release gates

Monitor upstream OTS security releases; review and update this snapshot promptly.
Prefer returning to a current maintained upstream wrapper when available. Preserve
`LICENSE`, the OTS and LZ4 licenses under `src/deps`, and the test-font license
under `tests/data`; include applicable notices when distributing compiled code.

Only rewritten sanitizer output may be rendered. Input/output quotas and a bounded
seekable sink do **not** cap OTS intermediate allocations. Production import
activation additionally requires a crash/timeout boundary and an honest resource
policy; process separation alone is neither a sandbox nor a proven memory limit.
Cross-platform C++ linking, the application MSRV and native WebView rendering must
be verified separately. This source snapshot does not clear Chicago font rights.
