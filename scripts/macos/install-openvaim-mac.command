#!/bin/bash
# openVaim one-step Mac installer.
#
# Run this in Terminal on your Mac:
#   curl -fsSL https://raw.githubusercontent.com/ashtonfang1/open-aim-mac/main/scripts/macos/install-openvaim-mac.command | bash
#
# What it does:
#   1. Downloads the openVaim source code from GitHub.
#   2. Uses Node.js 22 or newer if your Mac has it. If not, it downloads a private copy
#      of Node.js into a temp folder. It does not change your system.
#   3. Builds openVaim.app for this Mac (Apple Silicon or Intel).
#   4. Copies the app to /Applications (or ~/Applications) and opens it.
#      The openVaim icon then shows in the Dock.

set -eu

REPO_NAME="open-aim-mac"
SOURCE_URL="https://codeload.github.com/ashtonfang1/${REPO_NAME}/tar.gz/refs/heads/main"
NODE_VERSION="v24.24.0"
NODE_SHA256_ARM64="a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14"
NODE_SHA256_X64="584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272"
MIN_FREE_KB=8388608   # about 8 GB

WORK_DIR=""
say() { printf '\n==> %s\n' "$*"; }
die() { printf '\nError: %s\n' "$*" >&2; exit 1; }

cleanup() {
  if [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then
    rm -rf "$WORK_DIR"
  fi
}
trap cleanup EXIT

if [ "$(uname -s || true)" != "Darwin" ]; then
  die "This installer runs on macOS only. Run this command in Terminal on your Mac."
fi

case "$(uname -m)" in
  arm64)
    CHIP_NAME="Apple Silicon"
    BUILD_FLAG="--arm64"
    BUILT_APP_REL="dist/mac-arm64/openVaim.app"
    NODE_ARCH="arm64"
    NODE_SHA256="$NODE_SHA256_ARM64"
    ;;
  x86_64)
    CHIP_NAME="Intel"
    BUILD_FLAG="--x64"
    BUILT_APP_REL="dist/mac/openVaim.app"
    NODE_ARCH="x64"
    NODE_SHA256="$NODE_SHA256_X64"
    ;;
  *)
    die "This Mac has an unsupported CPU ($(uname -m)). openVaim needs an Apple Silicon or Intel Mac."
    ;;
esac

echo "openVaim installer for macOS (${CHIP_NAME})."
echo "This takes a few minutes. Keep the internet on. You need about 8 GB of free disk space."

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/openvaim-install.XXXXXX")"
FREE_KB="$(df -Pk "$WORK_DIR" | awk 'NR==2 {print $4}')"
case "$FREE_KB" in
  ''|*[!0-9]*) : ;;
  *)
    if [ "$FREE_KB" -lt "$MIN_FREE_KB" ]; then
      die "There is not enough free disk space (about 8 GB is needed). Free some space, then run the command again."
    fi
    ;;
esac

have_node() {
  command -v node >/dev/null 2>&1 || return 1
  local version major
  version="$(node -p 'process.versions.node' 2>/dev/null)" || return 1
  major="${version%%.*}"
  case "$major" in
    ''|*[!0-9]*) return 1 ;;
  esac
  [ "$major" -ge 22 ]
}

say "Checking Node.js"
if have_node; then
  echo "Found Node.js $(node -v)."
else
  say "Downloading a private copy of Node.js ${NODE_VERSION}"
  NODE_TAR="$WORK_DIR/node.tar.gz"
  mkdir -p "$WORK_DIR/node"
  curl -fL --retry 3 --retry-delay 2 -o "$NODE_TAR" \
    "https://nodejs.org/dist/${NODE_VERSION}/node-${NODE_VERSION}-darwin-${NODE_ARCH}.tar.gz" \
    || die "Could not download Node.js. Check your internet connection and run the command again."
  printf '%s  %s\n' "$NODE_SHA256" "$NODE_TAR" | shasum -a 256 -c - >/dev/null \
    || die "The Node.js download looks broken. Run the command again."
  tar -xzf "$NODE_TAR" -C "$WORK_DIR/node"
  rm -f "$NODE_TAR"
  export PATH="$WORK_DIR/node/node-${NODE_VERSION}-darwin-${NODE_ARCH}/bin:$PATH"
  have_node || die "Node.js did not start after download."
  echo "Ready: Node.js $(node -v)."
fi

say "Downloading openVaim source code"
SOURCE_TAR="$WORK_DIR/source.tar.gz"
curl -fL --retry 3 --retry-delay 2 -o "$SOURCE_TAR" "$SOURCE_URL" \
  || die "Could not download the openVaim source code. Check your internet connection and run the command again."
mkdir -p "$WORK_DIR/src"
tar -xzf "$SOURCE_TAR" -C "$WORK_DIR/src"
rm -f "$SOURCE_TAR"

SRC_DIR="$WORK_DIR/src/${REPO_NAME}-main"
[ -f "$SRC_DIR/app/package.json" ] || die "The openVaim source code did not unpack correctly."

say "Installing build tools"
cd "$SRC_DIR/app"
npm ci --include=dev --no-audit --no-fund --loglevel=error \
  || die "Could not install the build tools. Check your internet connection and run the command again."

say "Building openVaim.app (this is the slow part)"
node scripts/build-mac.mjs --dir "$BUILD_FLAG" \
  || die "The app build failed."

BUILT_APP="$SRC_DIR/app/$BUILT_APP_REL"
[ -d "$BUILT_APP" ] || die "The build did not create openVaim.app."

say "Installing openVaim.app"
STAGED_APP="$WORK_DIR/openVaim.app"
mv "$BUILT_APP" "$STAGED_APP"

if ! codesign --verify --deep --strict "$STAGED_APP" >/dev/null 2>&1; then
  echo "Signing openVaim.app for this Mac..."
  (cd "$SRC_DIR/app" && node -e "require('./build/macos/after-sign.cjs').runAdHocSign(process.argv[1])" "$STAGED_APP") \
    || die "Could not sign openVaim.app."
fi

# Free the build files before copying the app, so the disk has room for both copies.
cd "$WORK_DIR"
rm -rf "$WORK_DIR/src"

pkill -x openVaim >/dev/null 2>&1 || true
sleep 1

install_app() {
  rm -rf "$1" 2>/dev/null || return 1
  ditto "$STAGED_APP" "$1" || return 1
  xattr -dr com.apple.quarantine "$1" >/dev/null 2>&1 || true
  codesign --verify --deep --strict "$1" >/dev/null 2>&1
}

if [ -w /Applications ]; then
  APPS_DIR="/Applications"
else
  APPS_DIR="$HOME/Applications"
  mkdir -p "$APPS_DIR" || die "Could not create the folder $APPS_DIR."
fi
DEST_APP="$APPS_DIR/openVaim.app"
if ! install_app "$DEST_APP"; then
  APPS_DIR="$HOME/Applications"
  mkdir -p "$APPS_DIR" || die "Could not create the folder $APPS_DIR."
  DEST_APP="$APPS_DIR/openVaim.app"
  install_app "$DEST_APP" \
    || die "Could not copy openVaim.app to the Applications folder. Check disk space and folder permissions, then run the command again."
fi

say "Opening openVaim"
open "$DEST_APP"

LAUNCHED=0
for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do
  if pgrep -x openVaim >/dev/null 2>&1; then
    LAUNCHED=1
    break
  fi
  sleep 1
done

if [ "$LAUNCHED" = "1" ]; then
  say "openVaim is installed at: $DEST_APP"
  echo "Look for the openVaim icon in your Dock."
else
  printf '\nopenVaim is installed at: %s\n' "$DEST_APP" >&2
  printf 'But the app did not start. Open it from that folder and check for a message.\n' >&2
  exit 1
fi
