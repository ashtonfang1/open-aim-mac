#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "==> [open-aim macOS Port — Step 1/3] Applying Core Runtime & Darwin Filesystem Layer..."
node scripts/macos/apply-step1.mjs "$@"

if [[ "${1:-}" != "--dry-run" && "${1:-}" != "--rollback" ]]; then
  echo "==> Running Step 1 verification suite..."
  node scripts/macos/verify-step1.mjs
  echo "==> Step 1 complete. Ready for Step 2 (Input, Pointer Lock & WebGL2/Metal Tuning)."
fi
