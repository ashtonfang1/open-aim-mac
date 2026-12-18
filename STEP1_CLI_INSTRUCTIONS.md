# open-aim macOS Port — Step 1 of 3 (`core-runtime-and-filesystem`)

This archive makes `unkwsr/open-aim` bootable and filesystem-safe on macOS without breaking existing Windows builds. It is designed so **either** a shell CLI or an AI coding CLI agent can apply and verify it directly at the root of an `open-aim` clone.

## 3-Step Port Roadmap
1. **Step 1 (This Zip) — Core Runtime, Darwin Paths, Backups, VALORANT INI Bridge, Updater Guard & Menu Lifecycle**
   - Polyfills and resolves `~/Library/Application Support/AimTrainer` and `~/Library/Application Support/AimTrainer-Backups` on Darwin so `process.env.APPDATA` / `process.env.LOCALAPPDATA` never throw `ERR_INVALID_ARG_TYPE`.
   - Strips macOS Finder metadata (`.DS_Store`, `._*` AppleDouble files) from backup rotation/restoration in `app/backups.js`.
   - Bridges VALORANT settings import (`RiotUserSettings.ini`) on macOS: scans `~/Downloads`, `~/Desktop`, `AimTrainer/valorant-import`, CrossOver, and Whisky bottles, and registers a native macOS file-picker IPC (`openvaim:macos-pick-valorant-ini`) that stages any `.ini` into `<LOCALAPPDATA>/VALORANT/Saved/Config/.../Windows/RiotUserSettings.ini` so upstream's parser, preview, and Undo work unmodified.
   - Intercepts Windows `openVaim-Setup.exe` self-updater execution on macOS and routes to macOS release assets or GitHub Releases.
   - Protects macOS Application Menu (`Cmd+C`, `Cmd+V`, `Cmd+A`, `Cmd+Z`, `Cmd+Q`) from `Menu.setApplicationMenu(null)` while omitting `Cmd+R` so mid-round key presses never reload the game page, and cleanly exits the loopback server on `127.0.0.1:8000` when closed.
2. **Step 2 (Next Zip) — macOS Input, Pointer-Lock, Fullscreen & WebGL2/Metal Tuning**
   - `requestPointerLock({ unadjustedMovement: true })` `NotSupportedError` fallback shim, macOS `simpleFullScreen` `Esc`-key conflict fix, high-polling mouse handling, and Apple Silicon WebGL2/ANGLE Metal + Retina DPR tuning.
3. **Step 3 (Final Zip) — `electron-builder` Packaging, `.icns`, Entitlements & CI**
   - `build:mac` (`arm64` & `x64` `.dmg` + `.zip`), `entitlements.mac.plist` for Electron V8/Worker threads, `.icns` icon generator, ad-hoc signing / Gatekeeper helper, and `.github/workflows/build-macos.yml`.

---

## Quick Apply (Terminal or CLI Agent)

Extract this zip into the root of your `open-aim` repository (where `app/` and `scripts/` live), then run:

```bash
chmod +x apply-step1.sh
./apply-step1.sh
```

Or directly via Node.js 20+:

```bash
node scripts/macos/apply-step1.mjs --dry-run
node scripts/macos/apply-step1.mjs
node scripts/macos/verify-step1.mjs
```

To revert Step 1 file edits at any time:

```bash
node scripts/macos/apply-step1.mjs --rollback
```

---

## Extra Notes for AI Coding CLI Agents
If upstream `open-aim` refactored any target file since v1.5.x:
1. Ensure `require('./platform/index.cjs').initMacOSCoreRuntime()` runs at the very top of `app/main.js` **before** `backups.js`, VALORANT import, or updater modules evaluate `process.env.APPDATA` / `process.env.LOCALAPPDATA`.
2. If the VALORANT settings import UI button in `app/` shows a "VALORANT installation not found" banner on macOS, wire its fallback button to `window.openVaimMac?.pickValorantIni()` (exposed by `app/preload.js`) and re-trigger the import check once resolved.
3. Run `node scripts/macos/verify-step1.mjs` and confirm exit code `0`.
