#!/usr/bin/env bash
# Keep the same certificate across rebuilds so Keychain can recognize the dev app.
set -euo pipefail

if [[ $(uname -s) != Darwin ]]; then
  echo 'Signed development is macOS-only. Use npm run tauri:dev on this platform.' >&2
  exit 1
fi
if [[ -z ${ZDECK_DEV_SIGNING_IDENTITY:-} || ${ZDECK_DEV_SIGNING_IDENTITY:-} == - ]]; then
  echo 'Set ZDECK_DEV_SIGNING_IDENTITY to a Code Signing certificate name or SHA-1 (not ad-hoc "-"). See docs/development.md.' >&2
  exit 1
fi

if [[ ${1:-} == --run-binary ]]; then
  shift
  codesign --force --sign "$ZDECK_DEV_SIGNING_IDENTITY" --identifier com.deck.local "$1"
  exec "$@"
fi

# Cargo's runner is invoked after each successful build, before launching the app.
# Cargo splits runner strings on whitespace without interpreting shell quotes.
# Tauri runs Cargo in src-tauri; a relative path also handles checkout paths with spaces.
runner='bash ../scripts/tauri-dev-signed.sh --run-binary'
export CARGO_TARGET_AARCH64_APPLE_DARWIN_RUNNER="$runner"
export CARGO_TARGET_X86_64_APPLE_DARWIN_RUNNER="$runner"
exec ./node_modules/.bin/tauri dev "$@"
