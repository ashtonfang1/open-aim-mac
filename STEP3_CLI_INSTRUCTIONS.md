# open-aim macOS Port — Step 3 of 3 (`packaging-signing-entitlements-and-ci`)

This final archive completes the 3-step macOS compatibility suite for `unkwsr/open-aim`, turning the source-ready macOS runtime (Step 1) and input/fullscreen/WebGL2 layer (Step 2) into native, distributable Apple Silicon (`arm64`) and Intel (`x64`) `.app`, `.dmg`, and `.zip` builds—locally and in GitHub Actions.

## Complete 3-Step Summary
1. **Step 1 (`core-runtime-and-filesystem`)** — `~/Library/Application Support` path & env resolution, `.DS_Store`-safe backup rotation, VALORANT `RiotUserSettings.ini` macOS bridge + file picker IPC, `.exe` self-updater guard, and native macOS menu + loopback server shutdown lifecycle.
2. **Step 2 (`input-pointerlock-fullscreen-and-webgl2`)** — `requestPointerLock({ unadjustedMovement: true })` `NotSupportedError` fallback shim, post-lock Quartz cursor-warp spike filter, `simpleFullScreen` `Esc`-key guard, stuck-key focus recovery, trackpad inertia protection, Apple Silicon ANGLE/Metal flags + Retina `devicePixelRatio` smart cap, and lobby tuning drawer (`Option+Cmd+M`).
3. **Step 3 (This Zip — `packaging-signing-entitlements-and-ci`)**
   - **Non-Destructive `electron-builder` macOS Config**: Merges `build.mac`, `build.dmg`, `asarUnpack: ["platform/**"]`, `afterSign`, and `NSAppTransportSecurity.NSAllowsLocalNetworking` (`127.0.0.1:8000`) into `app/package.json` (or `app/electron-builder.json`) while keeping existing Windows `nsis` / Linux settings untouched. Produces `${productName}-${version}-mac-${arch}.${ext}` artifacts matching Step 1's release asset selector.
   - **Hardened Runtime V8 / WebAssembly / Worker Entitlements**: Ships `app/build/macos/entitlements.mac.plist` and `entitlements.mac.inherit.plist` (`allow-jit`, `allow-unsigned-executable-memory`, `network.client`, `network.server`, `files.user-selected.read-write`, without MAS `app-sandbox`) so Electron's V8 `ThreadIsolation` and worker launcher never trap on Apple Silicon.
   - **Inside-Out Ad-Hoc Signing + Optional Apple Notarization (`after-sign.cjs`)**: Automatically signs nested `.dylib`/`.framework`/Helper `.app` bundles inside-out with ad-hoc (`-`) + entitlements when `CSC_LINK` is absent (preventing Apple Silicon `amfid` launch crashes), and automatically notarizes via `@electron/notarize` or `xcrun notarytool` + `stapler` when Apple credentials are set.
   - **Finder `.app` Packaged Runtime Normalizer (`macos-packaged-runtime.cjs`)**: Fixes macOS Finder's `process.cwd() === '/'` read-only working directory and minimal `PATH` when `openVaim.app` is launched by double-clicking.
   - **Icon Pipeline & Bundled 1024x1024 Icon**: Bundles `app/build/macos/icon.png` (1024x1024) and `scripts/macos/generate-mac-icon.mjs` (converts upstream PNG/ICO icons and builds a Retina multi-resolution `icon.icns` on macOS via `sips` + `iconutil`).
   - **Gatekeeper Helper & GitHub Actions CI**: Includes `scripts/macos/install-or-unquarantine-mac.command` (clears `com.apple.quarantine` on unsigned community builds) and `.github/workflows/build-macos.yml` (`macos-15` runner, Git LFS, verification gate, artifact upload, and release upload).

---

## Quick Apply & Build (Terminal or CLI Agent)

Extract this zip into the root of your `open-aim` repository (after Step 1 and Step 2), then run:

```bash
chmod +x apply-step3.sh
./apply-step3.sh
```

Then install dependencies (if not already installed) and build or run:

```bash
cd app
npm install

# Launch dev mode directly:
npm start

# Package fast unpacked openVaim.app in app/dist/mac-arm64/ (or mac/):
npm run build:mac:dir

# Package distributable .dmg + .zip (+ .sha256) for your Mac's architecture:
npm run build:mac

# Package both Apple Silicon (arm64) and Intel (x64) .dmg + .zip:
npm run build:mac:all

# Package one universal .dmg + .zip that runs on Apple Silicon and Intel:
npm run build:mac:universal
```

If building in a clean CI fork without game assets populated in `base/` and `app/site/` yet (see `docs/game-files.md`), pass `--ci-smoke`:

```bash
cd app && node scripts/build-mac.mjs --arm64 --ci-smoke
```

To revert Step 3 file edits:

```bash
node scripts/macos/apply-step3.mjs --rollback
```
