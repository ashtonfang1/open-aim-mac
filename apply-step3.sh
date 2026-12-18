#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "==> [open-aim macOS Port — Step 3/3] Applying electron-builder macOS Packaging, Entitlements, Icon Pipeline & CI..."
node scripts/macos/apply-step3.mjs "$@"

if [[ "${1:-}" != "--dry-run" && "${1:-}" != "--rollback" ]]; then
  echo "==> Running complete 3-Step macOS verification suite..."
  node scripts/macos/verify-all-macos.mjs
  echo "==> All 3 macOS port steps applied and verified!"
  echo "    - Run from source:   cd app && npm install && npm start"
  echo "    - Package DMG & ZIP: cd app && npm run build:mac"
fi
