#!/usr/bin/env node
/**
 * Step 2 Automated Patcher for unkwsr/open-aim macOS compatibility.
 *
 * Usage:
 *   node scripts/macos/apply-step2.mjs            # Apply Step 2 patches idempotently
 *   node scripts/macos/apply-step2.mjs --dry-run  # Preview changes without writing
 *   node scripts/macos/apply-step2.mjs --rollback # Restore Step 2 backed-up files
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const ROLLBACK = args.has('--rollback');

const BACKUP_DIR = path.join(REPO_ROOT, '.macos-port-backups', 'step2');
const STEP1_MARKER = '/* [open-aim-macos-step1] */';
const STEP2_MARKER = '/* [open-aim-macos-step2] */';

function log(msg) {
  console.log(`[macos-step2] ${msg}`);
}

function warn(msg) {
  console.warn(`[macos-step2][warn] ${msg}`);
}

function backupFileOnce(relPath) {
  const abs = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(abs)) return;
  const backupTarget = path.join(BACKUP_DIR, relPath);
  if (!fs.existsSync(backupTarget) && !DRY_RUN) {
    fs.mkdirSync(path.dirname(backupTarget), { recursive: true });
    fs.copyFileSync(abs, backupTarget);
    log(`Backed up ${relPath} -> .macos-port-backups/step2/${relPath}`);
  }
}

function rollbackAll() {
  if (!fs.existsSync(BACKUP_DIR)) {
    log('No Step 2 backups found to roll back.');
    return;
  }
  const walk = (dir, base = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = path.join(base, entry.name);
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else {
        const dest = path.join(REPO_ROOT, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(full, dest);
        log(`Restored ${rel}`);
      }
    }
  };
  walk(BACKUP_DIR);
  log('Step 2 rollback complete.');
}

function isAppEsm() {
  const pkgPath = path.join(REPO_ROOT, 'app', 'package.json');
  if (!fs.existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg.type === 'module';
  } catch (_) {
    return false;
  }
}

function checkJsSyntax(absPath) {
  try {
    execFileSync(process.execPath, ['--check', absPath], { stdio: 'pipe' });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: (err.stderr && err.stderr.toString()) || err.message
    };
  }
}

function writeAndVerify(relPath, original, updated) {
  const abs = path.join(REPO_ROOT, relPath);
  backupFileOnce(relPath);
  fs.writeFileSync(abs, updated, 'utf8');
  const check = checkJsSyntax(abs);
  if (!check.ok) {
    fs.writeFileSync(abs, original, 'utf8');
    throw new Error(`Syntax check failed after patching ${relPath}; restored previous version.\n${check.error}`);
  }
}

/**
 * 1. Wire Step 2 into Step 1's `app/platform/index.cjs` if present.
 */
function patchPlatformIndexCjs() {
  const rel = path.join('app', 'platform', 'index.cjs');
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) {
    warn(`${rel} not found (Step 1 not detected yet; main.js standalone hook will still initialize Step 2).`);
    return { status: 'missing-step1-index', file: rel };
  }

  const original = fs.readFileSync(abs, 'utf8');
  if (original.includes(STEP2_MARKER)) {
    log(`${rel} already integrates Step 2.`);
    return { status: 'already-patched', file: rel };
  }

  let updated = original.replace(
    "const macUpdaterGuard = require('./macos-updater-guard.cjs');",
    `const macUpdaterGuard = require('./macos-updater-guard.cjs');\n${STEP2_MARKER}\nconst macStep2 = require('./step2-index.cjs');`
  );

  // If exact anchor wasn't found, insert require near top.
  if (!updated.includes(STEP2_MARKER)) {
    updated = `${STEP2_MARKER}\nconst macStep2 = require('./step2-index.cjs');\n` + updated;
  }

  // Call initMacOSInputAndDisplay inside initMacOSCoreRuntime before `initialized = true;`
  if (updated.includes('initialized = true;')) {
    updated = updated.replace(
      'initialized = true;',
      `macStep2.initMacOSInputAndDisplay(electron, options);\n  initialized = true;`
    );
  }

  // Export Step 2 helpers on module.exports if spread object exists
  if (updated.includes('...macUpdaterGuard')) {
    updated = updated.replace(
      '...macUpdaterGuard',
      '...macUpdaterGuard,\n  ...macStep2'
    );
  }

  if (DRY_RUN) {
    log(`[dry-run] Would wire Step 2 into ${rel}.`);
    return { status: 'dry-run', file: rel };
  }

  writeAndVerify(rel, original, updated);
  log(`Wired Step 2 into ${rel}.`);
  return { status: 'patched', file: rel };
}

/**
 * 2. Ensure `app/main.js` initializes Step 2 early (before `app.whenReady()`),
 *    whether Step 1 was already applied or not.
 */
function patchMainJs() {
  const rel = path.join('app', 'main.js');
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) {
    warn(`Skipped ${rel} (not found).`);
    return { status: 'missing', file: rel };
  }

  const original = fs.readFileSync(abs, 'utf8');
  if (original.includes(STEP2_MARKER)) {
    log(`${rel} already patched for Step 2.`);
    return { status: 'already-patched', file: rel };
  }

  const esm = isAppEsm() || /^\s*import\s+.+\s+from\s+['"]/m.test(original);
  let updated = original;

  if (original.includes('__macCore.initMacOSCoreRuntime();')) {
    // Step 1 bootstrap is already at the top of main.js! Attach an explicit Step 2 call
    // right below it so Step 2 is guaranteed active and self-documenting.
    const addon = esm
      ? `${STEP2_MARKER}\n__createMacRequire(import.meta.url)('./platform/step2-index.cjs').initMacOSInputAndDisplay();\n`
      : `${STEP2_MARKER}\nrequire('./platform/step2-index.cjs').initMacOSInputAndDisplay();\n`;
    updated = updated.replace(
      '__macCore.initMacOSCoreRuntime();',
      `__macCore.initMacOSCoreRuntime();\n${addon.trimEnd()}`
    );
  } else {
    const standalone = esm
      ? `${STEP2_MARKER}\nimport { createRequire as __createMacStep2Req } from 'node:module';\n__createMacStep2Req(import.meta.url)('./platform/step2-index.cjs').initMacOSInputAndDisplay();\n`
      : `${STEP2_MARKER}\nrequire('./platform/step2-index.cjs').initMacOSInputAndDisplay();\n`;

    if (/^#!.*\n/.test(updated)) {
      updated = updated.replace(/^(#!.*\n)/, `$1${standalone}`);
    } else if (/^\s*['"]use strict['"];?\s*\n/.test(updated)) {
      updated = updated.replace(/^(\s*['"]use strict['"];?\s*\n)/, `$1${standalone}`);
    } else {
      updated = `${standalone}${updated}`;
    }
  }

  if (DRY_RUN) {
    log(`[dry-run] Would patch ${rel} with Step 2 pre-ready GPU & fullscreen hooks.`);
    return { status: 'dry-run', file: rel };
  }

  writeAndVerify(rel, original, updated);
  log(`Patched and syntax-verified ${rel}.`);
  return { status: 'patched', file: rel };
}

/**
 * 3. Upgrade `app/preload.js`:
 *    - Avoid calling `contextBridge.exposeInMainWorld('openVaimMac', ...)` twice
 *      (which throws in Electron if Step 1 already exposed `openVaimMac`) by
 *      replacing Step 1's preload footer cleanly with a unified Step 1 + Step 2 bridge.
 *    - Inject `macos-input-webgl-shim.js` into the MAIN WORLD via `webFrame.executeJavaScript`
 *      using synchronous IPC (`openvaim:macos-get-renderer-shims`) so it works even
 *      inside Electron's `sandbox: true` preload before any page script creates WebGL2!
 */
function patchPreloadJs() {
  const rel = path.join('app', 'preload.js');
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) {
    warn(`Skipped ${rel} (not found; main-process dom-ready fallback will still inject shims).`);
    return { status: 'missing', file: rel };
  }

  const original = fs.readFileSync(abs, 'utf8');
  if (original.includes(STEP2_MARKER)) {
    log(`${rel} already patched for Step 2.`);
    return { status: 'already-patched', file: rel };
  }

  const unifiedPreloadBlock = `${STEP2_MARKER}
try {
  const __electron = require('electron');
  const __cb = __electron.contextBridge;
  const __ipc = __electron.ipcRenderer;
  const __wf = __electron.webFrame;

  if (process.platform === 'darwin' && __ipc) {
    // 1. Inject main-world Pointer Lock, Retina DPR & WebGL2/Metal shim BEFORE page scripts run.
    const __payload = __ipc.sendSync('openvaim:macos-get-renderer-shims');
    if (__payload && __payload.ok && __wf && typeof __wf.executeJavaScript === 'function') {
      if (__payload.shimCode) {
        __wf.executeJavaScript(__payload.shimCode).catch(() => {});
      }
      if (__payload.panelCode) {
        const __injectPanel = () => {
          __wf.executeJavaScript(__payload.panelCode).catch(() => {});
        };
        if (typeof window !== 'undefined' && window.document && window.document.readyState !== 'loading') {
          __injectPanel();
        } else if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
          window.addEventListener('DOMContentLoaded', __injectPanel, { once: true });
        }
      }
    }

    // 2. Expose unified Step 1 + Step 2 macOS bridge on window.openVaimMac.
    const __macApi = {
      platform: 'darwin',
      arch: process.arch,
      pickValorantIni: () => __ipc.invoke('openvaim:macos-pick-valorant-ini'),
      toggleFullScreen: () => __ipc.invoke('openvaim:macos-toggle-fullscreen'),
      setFullScreen: (flag) => __ipc.invoke('openvaim:macos-set-fullscreen', Boolean(flag)),
      getFullscreenState: () => __ipc.invoke('openvaim:macos-get-fullscreen-state'),
      setFullscreenMode: (mode) => __ipc.invoke('openvaim:macos-set-fullscreen-mode', mode),
      getDisplayInfo: () => __ipc.invoke('openvaim:macos-get-display-info')
    };

    if (__cb && typeof __cb.exposeInMainWorld === 'function') {
      __cb.exposeInMainWorld('openVaimMac', __macApi);
    } else if (typeof window !== 'undefined') {
      window.openVaimMac = __macApi;
    }
  }
} catch (_) {}
`;

  let baseText = original;
  // If Step 1 appended its preload block at the bottom of preload.js, replace that tail
  // cleanly so exposeInMainWorld('openVaimMac', ...) is only ever invoked once.
  const step1Idx = baseText.indexOf(STEP1_MARKER);
  if (step1Idx !== -1) {
    baseText = baseText.slice(0, step1Idx).trimEnd();
  } else {
    baseText = baseText.trimEnd();
  }

  const updated = `${baseText}\n\n${unifiedPreloadBlock}`;

  if (DRY_RUN) {
    log(`[dry-run] Would patch ${rel} with unified Step 1+2 bridge & early webFrame shim.`);
    return { status: 'dry-run', file: rel };
  }

  writeAndVerify(rel, original, updated);
  log(`Patched and syntax-verified ${rel}.`);
  return { status: 'patched', file: rel };
}

/**
 * 4. Optional enhancement for `app/smooth-scroll.js`:
 *    Upstream smooth-scroll glides mouse-wheel steps (~150ms) while intending to
 *    leave touchpads alone. On macOS Chromium, rapid trackpad gestures sometimes
 *    exceed single-tick heuristics; adding an explicit macOS pixel-wheel / horizontal
 *    pan check prevents double-smoothed floaty scrolling in Lobby & Playlists.
 */
function patchSmoothScrollJs() {
  const rel = path.join('app', 'smooth-scroll.js');
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) {
    return { status: 'not-present', file: rel };
  }

  const original = fs.readFileSync(abs, 'utf8');
  if (original.includes(STEP2_MARKER)) {
    log(`${rel} already patched for Step 2.`);
    return { status: 'already-patched', file: rel };
  }

  // Inject a capture-phase macOS trackpad detector helper marker at top that sets a
  // lightweight timestamp `window.__openVaimMacTrackpadActiveUntil` whenever non-integer
  // or multi-axis pixel-mode trackpad deltas arrive, without altering upstream structure.
  const helper = `${STEP2_MARKER}
(function () {
  if (typeof window === 'undefined' || !/Mac|Darwin/i.test((navigator && (navigator.platform || navigator.userAgent)) || '')) return;
  window.addEventListener('wheel', function (e) {
    if (e.deltaMode === 0 && (Math.abs(e.deltaX) > 0 || !Number.isInteger(e.deltaY) || Math.abs(e.deltaY) < 40)) {
      window.__openVaimMacTrackpadActiveUntil = Date.now() + 240;
    }
  }, { capture: true, passive: true });
})();
`;

  const updated = `${helper}\n${original}`;

  if (DRY_RUN) {
    log(`[dry-run] Would add macOS trackpad momentum awareness to ${rel}.`);
    return { status: 'dry-run', file: rel };
  }

  writeAndVerify(rel, original, updated);
  log(`Patched and syntax-verified ${rel}.`);
  return { status: 'patched', file: rel };
}

/**
 * 5. Optional Studio 3D (`app/studio/view3d.js` & `app/studio/detailed-map.js`) check:
 *    Note that `macos-input-webgl-shim.js` already upgrades ALL `getContext('webgl2')`
 *    and `window.devicePixelRatio` reads globally (including Studio's Three.js!).
 *    Here we also check syntax and ensure any hardcoded `window.devicePixelRatio > 2`
 *    or missing `powerPreference` in `new THREE.WebGLRenderer({...})` gets tuned cleanly.
 */
function patchStudioRenderers() {
  const targets = [
    path.join('app', 'studio', 'view3d.js'),
    path.join('app', 'studio', 'detailed-map.js')
  ];
  const results = [];

  for (const rel of targets) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) {
      results.push({ status: 'not-present', file: rel });
      continue;
    }

    const original = fs.readFileSync(abs, 'utf8');
    if (original.includes(STEP2_MARKER)) {
      results.push({ status: 'already-patched', file: rel });
      continue;
    }

    let updated = original;
    if (/new\s+THREE\.WebGLRenderer\s*\(\s*\{/.test(updated) && !/powerPreference/.test(updated)) {
      updated = `${STEP2_MARKER}\n` + updated.replace(
        /new\s+THREE\.WebGLRenderer\s*\(\s*\{/g,
        `new THREE.WebGLRenderer({ powerPreference: 'high-performance', `
      );
    } else if (/new\s+THREE\.WebGLRenderer\s*\(\s*\)/.test(updated)) {
      updated = `${STEP2_MARKER}\n` + updated.replace(
        /new\s+THREE\.WebGLRenderer\s*\(\s*\)/g,
        `new THREE.WebGLRenderer({ powerPreference: 'high-performance' })`
      );
    } else {
      results.push({ status: 'covered-by-global-webgl-shim', file: rel });
      continue;
    }

    if (DRY_RUN) {
      log(`[dry-run] Would tune THREE.WebGLRenderer in ${rel}.`);
      results.push({ status: 'dry-run', file: rel });
      continue;
    }

    writeAndVerify(rel, original, updated);
    log(`Tuned THREE.WebGLRenderer in ${rel}.`);
    results.push({ status: 'patched', file: rel });
  }

  return results;
}

function main() {
  if (ROLLBACK) {
    rollbackAll();
    return;
  }

  const requiredStep2Files = [
    'app/platform/step2-index.cjs',
    'app/platform/macos-gpu-flags.cjs',
    'app/platform/macos-window-fullscreen.cjs',
    'app/platform/macos-input-webgl-shim.js',
    'app/platform/macos-settings-panel.js'
  ];

  for (const rel of requiredStep2Files) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing ${rel}. Extract the Step 2 zip at the root of the open-aim repository first.`);
    }
  }

  log(`Target repository root: ${REPO_ROOT}${DRY_RUN ? ' (DRY RUN)' : ''}`);

  const results = [
    patchPlatformIndexCjs(),
    patchMainJs(),
    patchPreloadJs(),
    patchSmoothScrollJs(),
    ...patchStudioRenderers()
  ];

  log('Step 2 summary:');
  for (const r of results) {
    log(`  - ${r.file}: ${r.status}`);
  }
  log('Run `node scripts/macos/verify-step2.mjs` next to validate Step 2.');
}

main();
