# open-aim macOS Port — Step 2 of 3 (`input-pointerlock-fullscreen-and-webgl2`)

This archive builds on **Step 1** (`open-aim-macos-step1-core-runtime.zip`) to make aiming, pointer lock, fullscreen, Retina scaling, trackpads/high-polling mice, and WebGL2/ANGLE Metal feel crisp and reliable on macOS (Apple Silicon `arm64` & Intel `x64`).

## 3-Step Port Roadmap
1. **Step 1 (Completed) — Core Runtime, Darwin Paths/Backups, VALORANT `.ini` Bridge, Updater Guard & Menu Lifecycle**
2. **Step 2 (This Zip) — Input, Pointer-Lock, Esc-Safe Fullscreen & WebGL2/Metal Tuning**
   - **`requestPointerLock` Fallback & Raw Input Detection**: Wraps `Element.prototype.requestPointerLock` in the main world so `{ unadjustedMovement: true }` is tried first and seamlessly falls back to standard `requestPointerLock()` if Chromium on macOS rejects or throws `NotSupportedError` (preventing unlocked-cursor softlocks when starting a round).
   - **Post-Lock Cursor-Warp Spike Filter**: Filters the single synthetic Quartz cursor-recentering `mousemove` jump emitted right after `pointerlockchange` so rounds do not start with an unwanted camera snap.
   - **Esc-Safe Borderless Fullscreen (`simpleFullScreen`)**: Wraps `BrowserWindow.setFullScreen` / `isFullScreen` on Darwin to use `simpleFullScreen` by default—avoiding the 700ms Mission Control Space slide, preventing the macOS menu bar / camera notch from dropping over the HUD on upward flicks, and stopping `Esc` (pause round) from yanking the player out of fullscreen. Supports `F11`, `Alt+Enter`, and `Ctrl+Cmd+F`, plus live switching to native Space fullscreen if desired.
   - **Stuck Movement Key & Trackpad Guards**: Releases held `WASD` keys cleanly if `Command` (`Meta`) or `Cmd+Tab` focus loss swallows a `keyup` on macOS, prevents two-finger swipe history navigation (`OverscrollHistoryNavigation`), suppresses sub-pixel trackpad momentum weapon-wheel cycling while aiming, and prevents double-smoothed scrolling in `app/smooth-scroll.js`.
   - **Apple Silicon WebGL2 / ANGLE Metal & Retina DPR Smart Cap**: Enables `--use-angle=metal`, `--force_high_performance_gpu`, App-Nap prevention (`powerSaveBlocker`), high-performance WebGL2 contexts across both `HTMLCanvasElement` and worker `OffscreenCanvas`, and a live Retina `devicePixelRatio` cap (`1.0x Max FPS`, `1.5x Balanced`, `2.0x Native Retina`).
   - **Zero-Round-Overhead macOS Tuning Drawer**: Press `Option+Command+M` (`Alt+Meta+M`) in the lobby (completely dormant during rounds) to adjust Retina render scale, switch fullscreen behavior, inspect refresh rate / raw input status, or click **Import RiotUserSettings.ini**.
3. **Step 3 (Final Zip) — `electron-builder` macOS Packaging, `.icns`, Entitlements & CI**
   - `build:mac` (`arm64` & `x64` `.dmg` + `.zip`), `entitlements.mac.plist` for V8/Worker mode, `.icns` icon generator, ad-hoc signing / Gatekeeper helper, and `.github/workflows/build-macos.yml`.

---

## Quick Apply (Terminal or CLI Agent)

Extract this zip into the root of your `open-aim` repository (after Step 1), then run:

```bash
chmod +x apply-step2.sh
./apply-step2.sh
```

Or run individual Node.js commands:

```bash
node scripts/macos/apply-step2.mjs --dry-run
node scripts/macos/apply-step2.mjs
node scripts/macos/verify-step2.mjs
```

To revert Step 2 file edits (restoring the post-Step-1 state):

```bash
node scripts/macos/apply-step2.mjs --rollback
```

---

## Optional Environment Overrides on macOS
- `OPENVAIM_MAC_VSYNC=1` — Keep strict CoreAnimation / ProMotion VSync instead of `--disable-frame-rate-limit`.
- `OPENVAIM_MAC_NATIVE_SPACES_FULLSCREEN=1` — Default to macOS Mission Control Space fullscreen instead of instant `simpleFullScreen`.
- `OPENVAIM_MAC_SAFE_GPU=1` — Skip `--use-angle=metal` / `--ignore-gpu-blocklist` GPU flags when debugging older GPUs.

---

## Extra Notes for AI Coding CLI Agents
1. `apply-step2.mjs` automatically merges Step 1 and Step 2 `window.openVaimMac` methods into a **single** `contextBridge.exposeInMainWorld('openVaimMac', ...)` call inside `app/preload.js` so Electron does not throw duplicate-binding errors.
2. `preload.js` fetches `macos-input-webgl-shim.js` synchronously via `ipcRenderer.sendSync('openvaim:macos-get-renderer-shims')` and injects it via `webFrame.executeJavaScript(...)`, so it works even under `sandbox: true` and `contextIsolation: true` before the game engine initializes WebGL2.
3. Confirm `node scripts/macos/verify-step2.mjs` exits with status `0` before moving to Step 3.
