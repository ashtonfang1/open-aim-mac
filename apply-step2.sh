#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "==> [open-aim macOS Port — Step 2/3] Applying Input, Pointer Lock, Fullscreen & WebGL2/Metal Layer..."
node scripts/macos/apply-step2.mjs "$@"

if [[ "${1:-}" != "--dry-run" && "${1:-}" != "--rollback" ]]; then
  echo "==> Running Step 2 verification suite..."
  node scripts/macos/verify-step2.mjs
  echo "==> Step 2 complete. Ready for Step 3 (electron-builder macOS Packaging, .icns, Entitlements & CI)."
fi
