#!/usr/bin/env bash
set -euo pipefail

# Double-clickable / CLI helper for community (unsigned / ad-hoc signed) openVaim builds on macOS.
# Removes Gatekeeper `com.apple.quarantine` extended attributes ("openVaim is damaged and can't be opened")
# and verifies the bundle's Mach-O code signature.

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "This helper only runs on macOS (Darwin)."
  exit 1
fi

TARGET_APP="${1:-}"

if [[ -z "$TARGET_APP" ]]; then
  CANDIDATES=(
    "/Applications/openVaim.app"
    "$HOME/Applications/openVaim.app"
    "$SCRIPT_DIR/openVaim.app"
    "$SCRIPT_DIR/mac-arm64/openVaim.app"
    "$SCRIPT_DIR/mac-x64/openVaim.app"
    "$SCRIPT_DIR/mac-universal/openVaim.app"
    "$SCRIPT_DIR/mac/openVaim.app"
    "$SCRIPT_DIR/../../app/dist/mac-arm64/openVaim.app"
    "$SCRIPT_DIR/../../app/dist/mac-x64/openVaim.app"
    "$SCRIPT_DIR/../../app/dist/mac-universal/openVaim.app"
    "$SCRIPT_DIR/../../app/dist/mac/openVaim.app"
  )
  for c in "${CANDIDATES[@]}"; do
    if [[ -d "$c" ]]; then
      TARGET_APP="$c"
      break
    fi
  done
fi

if [[ -z "$TARGET_APP" || ! -d "$TARGET_APP" ]]; then
  echo "Could not locate openVaim.app automatically."
  echo "Drag openVaim.app into /Applications first, or run:"
  echo "  $0 /path/to/openVaim.app"
  exit 1
fi

echo "==> Clearing macOS Gatekeeper quarantine attribute on: $TARGET_APP"
xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true

echo "==> Verifying code signature..."
if ! codesign --verify --deep --strict "$TARGET_APP" 2>/dev/null; then
  echo "==> Re-applying local ad-hoc signature for Apple Silicon compatibility..."
  codesign --force --deep --sign - "$TARGET_APP"
fi

echo "==> Ready! You can now launch: $TARGET_APP"
if [[ "${OPENVAIM_OPEN_AFTER_FIX:-0}" == "1" ]]; then
  open "$TARGET_APP"
fi
