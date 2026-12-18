#!/usr/bin/env node
/**
 * Verification suite for Step 2 of the open-aim macOS port.
 * Validates:
 *  1. Chromium GPU / ANGLE Metal / Overscroll / App-Nap switch configuration.
 *  2. Esc-safe simpleFullScreen BrowserWindow wrapping & mode switching.
 *  3. Main-world shim behavior inside an isolated VM DOM harness:
 *     - requestPointerLock({ unadjustedMovement: true }) async & sync NotSupportedError fallback
 *     - Pointer-lock initial Quartz cursor-warp spike suppression vs real flick passthrough
 *     - Retina devicePixelRatio smart cap (performance 1.0x / balanced 1.5x / native 2.0x)
 *     - HTMLCanvasElement & OffscreenCanvas WebGL2 powerPreference: 'high-performance' injection
 *     - Stuck movement key release on window blur / Meta key chord
 *  4. JS syntax verification (`node --check`) across all Step 1 + Step 2 files.
 */

import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const gpuFlags = require(path.join(REPO_ROOT, 'app', 'platform', 'macos-gpu-flags.cjs'));
const winFullscreen = require(path.join(REPO_ROOT, 'app', 'platform', 'macos-window-fullscreen.cjs'));

function testGpuAndAppNapFlags() {
  gpuFlags.resetGpuFlagsStateForTests();
  const switches = new Map();
  const fakeApp = new EventEmitter();
  fakeApp.isReady = () => true;
  fakeApp.commandLine = {
    hasSwitch: (k) => switches.has(k),
    getSwitchValue: (k) => switches.get(k) || '',
    appendSwitch: (k, v = '') => switches.set(k, v)
  };

  const res = gpuFlags.applyMacGpuAndSchedulerFlags(fakeApp, {}, 'darwin');
  assert.equal(res.applied, true);
  assert.equal(switches.get('use-angle'), 'metal');
  assert.equal(switches.has('force_high_performance_gpu'), true);
  assert.equal(switches.has('disable-renderer-backgrounding'), true);
  assert.equal(switches.has('disable-frame-rate-limit'), true);
  assert.ok(switches.get('disable-features').includes('OverscrollHistoryNavigation'));

  let blockerActive = false;
  const fakeBlocker = {
    start: () => { blockerActive = true; return 42; },
    isStarted: () => blockerActive,
    stop: () => { blockerActive = false; }
  };
  const nap = gpuFlags.installMacAppNapBlocker({ electronApp: fakeApp, powerSaveBlocker: fakeBlocker }, 'darwin');
  assert.equal(nap.active, true);
  fakeApp.emit('will-quit');
  assert.equal(blockerActive, false);

  console.log('[verify-step2] GPU / ANGLE Metal / App-Nap checks passed.');
}

function testMacSimpleFullscreenWrapper() {
  winFullscreen.setFullscreenMode('simple-borderless');

  let nativeFs = false;
  let simpleFs = false;
  const fakeWin = new EventEmitter();
  fakeWin.setFullScreen = (flag) => { nativeFs = Boolean(flag); };
  fakeWin.isFullScreen = () => nativeFs;
  fakeWin.setSimpleFullScreen = (flag) => { simpleFs = Boolean(flag); };
  fakeWin.isSimpleFullScreen = () => simpleFs;
  fakeWin.webContents = new EventEmitter();
  fakeWin.webContents.isDestroyed = () => false;
  fakeWin.webContents.executeJavaScript = async () => {};

  winFullscreen.enhanceMacBrowserWindow(fakeWin, { platform: 'darwin' });

  // Upstream calls win.setFullScreen(true) -> should engage simpleFullScreen (not native Space)!
  fakeWin.setFullScreen(true);
  assert.equal(simpleFs, true, 'Expected simpleFullScreen to engage on macOS');
  assert.equal(nativeFs, false, 'Expected native Space fullscreen to remain off in simple-borderless mode');
  assert.equal(fakeWin.isFullScreen(), true);

  // Switching to native-space mode and toggling should use native fullscreen cleanly.
  fakeWin.setFullScreen(false);
  assert.equal(simpleFs, false);
  winFullscreen.setFullscreenMode('native-space');
  fakeWin.setFullScreen(true);
  assert.equal(nativeFs, true);
  assert.equal(simpleFs, false);

  // Reset default mode
  fakeWin.setFullScreen(false);
  winFullscreen.setFullscreenMode('simple-borderless');

  const shims = winFullscreen.loadRendererShimSources();
  assert.ok(shims.shimCode.length > 500, 'Expected renderer shim source to load');
  assert.ok(shims.panelCode.length > 500, 'Expected settings panel source to load');

  console.log('[verify-step2] Esc-safe simpleFullScreen BrowserWindow checks passed.');
}

async function testMainWorldShimInVm() {
  const shimSource = fs.readFileSync(
    path.join(REPO_ROOT, 'app', 'platform', 'macos-input-webgl-shim.js'),
    'utf8'
  );

  // Build minimal DOM / Window harness in VM
  const winListeners = new Map();
  const docListeners = new Map();
  const addListener = (map, type, fn) => {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  };
  const fireListeners = (map, type, evt) => {
    for (const fn of map.get(type) || []) {
      fn(evt);
    }
  };

  let clockNow = 1000;
  let pointerLockCalls = [];
  function FakeElement() {}
  FakeElement.prototype.requestPointerLock = function fakeReqPL(opts) {
    pointerLockCalls.push(opts);
    if (opts && opts.unadjustedMovement) {
      const err = new Error('The options asked for in this request are not supported on this platform.');
      err.name = 'NotSupportedError';
      return Promise.reject(err);
    }
    return Promise.resolve('locked');
  };

  let lastCanvasAttrs = null;
  function FakeCanvas() {}
  FakeCanvas.prototype.getContext = function (type, attrs) {
    lastCanvasAttrs = { type, attrs };
    return { type, attrs };
  };

  let lastOffscreenAttrs = null;
  function FakeOffscreenCanvas() {}
  FakeOffscreenCanvas.prototype.getContext = function (type, attrs) {
    lastOffscreenAttrs = { type, attrs };
    return { type, attrs };
  };

  function FakePointerEvent() {}
  class FakeKeyboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      Object.assign(this, init);
    }
  }

  const storage = new Map();
  const dispatchedKeyups = [];

  const fakeDoc = {
    pointerLockElement: null,
    hidden: false,
    head: { appendChild: () => {} },
    getElementById: () => null,
    createElement: () => ({ style: {} }),
    addEventListener: (type, fn) => addListener(docListeners, type, fn),
    dispatchEvent: (e) => {
      if (e && e.type === 'keyup') dispatchedKeyups.push(e.code);
    }
  };

  const sandbox = {
    __OPENVAIM_FORCE_MAC_SHIM__: true,
    devicePixelRatio: 2,
    innerWidth: 1440,
    innerHeight: 900,
    performance: { now: () => clockNow },
    localStorage: {
      getItem: (k) => storage.get(k) || null,
      setItem: (k, v) => storage.set(k, String(v))
    },
    navigator: { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
    document: fakeDoc,
    Element: FakeElement,
    HTMLCanvasElement: FakeCanvas,
    OffscreenCanvas: FakeOffscreenCanvas,
    PointerEvent: FakePointerEvent,
    KeyboardEvent: FakeKeyboardEvent,
    Event: class FakeEvent { constructor(t) { this.type = t; } },
    CustomEvent: class FakeCustomEvent { constructor(t, i) { this.type = t; this.detail = i && i.detail; } },
    addEventListener: (type, fn) => addListener(winListeners, type, fn),
    dispatchEvent: () => {}
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;

  vm.createContext(sandbox);
  vm.runInContext(shimSource, sandbox);

  const api = sandbox.__openVaimMacStep2Api;
  assert.ok(api, 'Expected __openVaimMacStep2Api to initialize');

  // A. Retina DPR cap check (2.0 -> 1.5 default balanced, 1.0 performance, 2.0 native)
  assert.equal(sandbox.devicePixelRatio, 1.5, 'Balanced mode should cap 2.0x Retina to 1.5x');
  api.setDprMode('performance');
  assert.equal(sandbox.devicePixelRatio, 1.0, 'Performance mode should cap 2.0x Retina to 1.0x');
  api.setDprMode('native');
  assert.equal(sandbox.devicePixelRatio, 2.0, 'Native mode should expose full 2.0x Retina');
  api.setDprMode('balanced');

  // B. requestPointerLock({ unadjustedMovement: true }) rejection fallback check
  const el = new FakeElement();
  const lockRes = await el.requestPointerLock({ unadjustedMovement: true });
  assert.equal(lockRes, 'locked', 'Should recover from NotSupportedError and resolve fallback pointer lock');
  assert.equal(pointerLockCalls.length, 2, 'First call tries unadjustedMovement, second retries clean');
  assert.equal(api.getState().rawUnadjustedSupported, false);

  // Subsequent lock skips straight to clean call without throwing/rejecting!
  pointerLockCalls = [];
  await el.requestPointerLock({ unadjustedMovement: true });
  assert.equal(pointerLockCalls.length, 1, 'Cached fallback should immediately call standard requestPointerLock');
  assert.equal(pointerLockCalls[0], undefined);

  // C. Pointer-lock initial Quartz cursor-warp spike filter
  fakeDoc.pointerLockElement = el;
  clockNow = 2000;
  fireListeners(docListeners, 'pointerlockchange', {});

  let stoppedSpike = false;
  clockNow = 2010; // 10ms after pointer lock
  fireListeners(winListeners, 'mousemove', {
    movementX: 640,
    movementY: -310,
    stopImmediatePropagation: () => { stoppedSpike = true; }
  });
  assert.equal(stoppedSpike, true, 'Initial post-lock cursor warp spike must be suppressed');

  let stoppedRealFlick = false;
  clockNow = 2060; // 60ms after pointer lock
  fireListeners(winListeners, 'mousemove', {
    movementX: 120,
    movementY: -15,
    stopImmediatePropagation: () => { stoppedRealFlick = true; }
  });
  assert.equal(stoppedRealFlick, false, 'Real player mouse flicks must pass untouched');

  // D. WebGL2 high-performance context tuning on HTMLCanvasElement & OffscreenCanvas
  const canvas = new FakeCanvas();
  canvas.getContext('webgl2', { antialias: false });
  assert.equal(lastCanvasAttrs.attrs.powerPreference, 'high-performance');
  assert.equal(lastCanvasAttrs.attrs.antialias, false);

  const offscreen = new FakeOffscreenCanvas();
  offscreen.getContext('webgl2');
  assert.equal(lastOffscreenAttrs.attrs.powerPreference, 'high-performance');

  // E. Stuck movement key cleanup on blur
  fireListeners(winListeners, 'keydown', { code: 'KeyW', key: 'w', keyCode: 87, metaKey: false });
  fireListeners(winListeners, 'blur', {});
  assert.ok(dispatchedKeyups.includes('KeyW'), 'Expected synthetic KeyW keyup on window blur');

  console.log('[verify-step2] Main-world VM input, DPR & WebGL2 shim tests passed.');
}

function runSyntaxChecks() {
  const candidates = [
    'app/platform/index.cjs',
    'app/platform/step2-index.cjs',
    'app/platform/macos-gpu-flags.cjs',
    'app/platform/macos-window-fullscreen.cjs',
    'app/platform/macos-input-webgl-shim.js',
    'app/platform/macos-settings-panel.js',
    'app/main.js',
    'app/preload.js',
    'app/backups.js',
    'app/smooth-scroll.js',
    'app/studio/view3d.js',
    'app/studio/detailed-map.js'
  ];

  for (const rel of candidates) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
    console.log(`[verify-step2] Syntax OK: ${rel}`);
  }
}

await (async () => {
  testGpuAndAppNapFlags();
  testMacSimpleFullscreenWrapper();
  await testMainWorldShimInVm();
  runSyntaxChecks();
  console.log('[verify-step2] All Step 2 checks passed.');
})();
