'use strict';

/**
 * Step 2 Entrypoint: open-aim macOS Input, Pointer-Lock, Fullscreen & WebGL2/Metal Coordinator.
 *
 * Safe to invoke on all platforms (no-op on Windows & Linux).
 * Integrates seamlessly with Step 1 (`app/platform/index.cjs`) or runs standalone.
 */

const gpuFlags = require('./macos-gpu-flags.cjs');
const winFullscreen = require('./macos-window-fullscreen.cjs');

let step2Initialized = false;

function initMacOSInputAndDisplay(electronModules = {}, options = {}) {
  if (step2Initialized) return getStep2Api();

  let electron = electronModules;
  if (!electron || (!electron.app && !electron.BrowserWindow)) {
    try {
      electron = require('electron');
    } catch (_) {
      electron = {};
    }
  }

  const { app, BrowserWindow, ipcMain, screen, powerSaveBlocker } = electron;
  const platform = options.platform || process.platform;

  if (platform === 'darwin') {
    // 1. Apply pre-ready Chromium GPU / ANGLE Metal / Overscroll / Frame-pacing switches.
    gpuFlags.applyMacGpuAndSchedulerFlags(app, options.env || process.env, platform);

    // 2. Prevent macOS App Nap from downclocking Web Workers & audio timers during drills.
    gpuFlags.installMacAppNapBlocker({ electronApp: app, powerSaveBlocker }, platform);

    // 3. Hook BrowserWindow creation for Esc-safe simpleFullScreen, F11/Alt+Enter,
    //    display refresh diagnostics, and synchronous preload shim delivery.
    winFullscreen.registerStep2WindowAndIpcHooks(
      { electronApp: app, BrowserWindow, ipcMain, screen },
      { platform }
    );
  }

  step2Initialized = true;
  return getStep2Api();
}

function getStep2Api() {
  return {
    gpuFlags,
    winFullscreen
  };
}

module.exports = {
  initMacOSInputAndDisplay,
  getStep2Api,
  ...gpuFlags,
  ...winFullscreen
};
