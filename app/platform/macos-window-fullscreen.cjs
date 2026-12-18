'use strict';

/**
 * Step 2 (open-aim macOS port): Esc-Safe macOS Fullscreen, Window Enhancer,
 * Display Refresh-Rate Inspector, and Sandboxed-Safe Renderer Shim Supplier.
 *
 * Why macOS fullscreen needs special handling in an Electron aim trainer:
 *  - Standard `win.setFullScreen(true)` on macOS moves the window to a separate
 *    Mission Control Space (~700ms slide animation), drops the macOS menu bar
 *    over the top of the screen whenever the player flicks upward, AND causes
 *    macOS/Chromium to intercept the `Escape` key to exit fullscreen when the
 *    player only wanted to pause the round or release pointer lock.
 *  - Routing fullscreen through `win.setSimpleFullScreen(flag)` on Darwin gives
 *    instant (0ms), Esc-safe, borderless fullscreen on the current Space with
 *    no menu-bar hover intrusion. Players who explicitly prefer macOS Space
 *    fullscreen can switch modes live (`native-space` vs `simple-borderless`).
 */

const fs = require('fs');
const path = require('path');

let fullscreenMode = process.env.OPENVAIM_MAC_NATIVE_SPACES_FULLSCREEN === '1'
  ? 'native-space'
  : 'simple-borderless';

let cachedShims = null;

function loadRendererShimSources() {
  if (cachedShims) return cachedShims;
  const shimPath = path.join(__dirname, 'macos-input-webgl-shim.js');
  const panelPath = path.join(__dirname, 'macos-settings-panel.js');

  let shimCode = '';
  let panelCode = '';
  try {
    shimCode = fs.readFileSync(shimPath, 'utf8');
  } catch (err) {
    console.warn('[openVaim macOS] Could not read macos-input-webgl-shim.js:', err && err.message);
  }
  try {
    panelCode = fs.readFileSync(panelPath, 'utf8');
  } catch (err) {
    console.warn('[openVaim macOS] Could not read macos-settings-panel.js:', err && err.message);
  }

  cachedShims = { shimCode, panelCode };
  return cachedShims;
}

function getFullscreenMode() {
  return fullscreenMode;
}

function setFullscreenMode(mode) {
  if (mode === 'native-space' || mode === 'simple-borderless') {
    fullscreenMode = mode;
  }
  return fullscreenMode;
}

/**
 * Wraps a BrowserWindow on Darwin so any upstream call to `win.setFullScreen(bool)`
 * or `win.isFullScreen()` transparently uses `simpleFullScreen` when configured,
 * and adds F11 / Cmd+Ctrl+F / Alt+Enter keyboard support.
 */
function enhanceMacBrowserWindow(win, options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'darwin' || !win || win.__openvaimMacStep2Enhanced) {
    return win;
  }
  win.__openvaimMacStep2Enhanced = true;

  const origSetFullScreen = typeof win.setFullScreen === 'function'
    ? win.setFullScreen.bind(win)
    : null;
  const origIsFullScreen = typeof win.isFullScreen === 'function'
    ? win.isFullScreen.bind(win)
    : () => false;
  const hasSimpleApi = typeof win.setSimpleFullScreen === 'function' &&
    typeof win.isSimpleFullScreen === 'function';

  win.__origSetFullScreen = origSetFullScreen;
  win.__origIsFullScreen = origIsFullScreen;

  if (origSetFullScreen && hasSimpleApi) {
    win.isFullScreen = function macIsFullScreen() {
      return Boolean(win.isSimpleFullScreen() || origIsFullScreen());
    };

    win.setFullScreen = function macSetFullScreen(flag) {
      const target = Boolean(flag);
      if (fullscreenMode === 'simple-borderless') {
        // If currently in a native Space fullscreen, leave it first before entering simpleFullScreen.
        if (!target && origIsFullScreen()) {
          origSetFullScreen(false);
        }
        if (win.isSimpleFullScreen() !== target) {
          win.setSimpleFullScreen(target);
          try {
            win.emit(target ? 'enter-full-screen' : 'leave-full-screen');
          } catch (_) {}
        }
        return;
      }
      // 'native-space' mode: clean up simpleFullScreen if active, then use native Space fullscreen.
      if (win.isSimpleFullScreen()) {
        win.setSimpleFullScreen(false);
      }
      return origSetFullScreen(target);
    };
  }

  const wc = win.webContents;
  if (wc && typeof wc.on === 'function') {
    // Support F11 (Windows muscle memory) and Alt+Enter to toggle fullscreen cleanly on macOS.
    wc.on('before-input-event', (event, input) => {
      if (!input || input.type !== 'keyDown' || input.isAutoRepeat) return;
      const isF11 = input.key === 'F11' && !input.meta && !input.alt && !input.control;
      const isAltEnter = input.key === 'Enter' && input.alt && !input.meta && !input.control;
      if (isF11 || isAltEnter) {
        event.preventDefault();
        win.setFullScreen(!win.isFullScreen());
      }
    });

    // Belt-and-suspenders fallback: if a window did not run our preload webFrame injection,
    // ensure the main-world shim and lobby settings helper still load on dom-ready.
    wc.on('dom-ready', () => {
      if (wc.isDestroyed && wc.isDestroyed()) return;
      const { shimCode, panelCode } = loadRendererShimSources();
      if (shimCode && typeof wc.executeJavaScript === 'function') {
        wc.executeJavaScript(shimCode, true).catch(() => {});
      }
      if (panelCode && typeof wc.executeJavaScript === 'function') {
        wc.executeJavaScript(panelCode, true).catch(() => {});
      }
    });
  }

  return win;
}

function getDisplayDiagnostics({ screen, BrowserWindow, targetWindow } = {}) {
  const info = {
    platform: process.platform,
    arch: process.arch,
    fullscreenMode,
    isFullScreen: false,
    scaleFactor: 1,
    displayFrequency: 60,
    bounds: null,
    internal: false
  };

  let win = targetWindow;
  if (!win && BrowserWindow && typeof BrowserWindow.getFocusedWindow === 'function') {
    win = BrowserWindow.getFocusedWindow() || (BrowserWindow.getAllWindows()[0] || null);
  }
  if (win && typeof win.isFullScreen === 'function') {
    info.isFullScreen = win.isFullScreen();
  }

  if (screen) {
    try {
      const display = (win && typeof win.getBounds === 'function' && typeof screen.getDisplayMatching === 'function')
        ? screen.getDisplayMatching(win.getBounds())
        : (typeof screen.getPrimaryDisplay === 'function' ? screen.getPrimaryDisplay() : null);
      if (display) {
        info.scaleFactor = display.scaleFactor || 1;
        info.displayFrequency = Math.round(display.displayFrequency || 60) || 60;
        info.bounds = display.bounds || null;
        info.internal = Boolean(display.internal);
      }
    } catch (_) {}
  }

  return info;
}

function registerStep2WindowAndIpcHooks({
  electronApp,
  BrowserWindow,
  ipcMain,
  screen
} = {}, options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'darwin') return { registered: false, reason: 'not-darwin' };

  if (electronApp && typeof electronApp.on === 'function') {
    electronApp.on('browser-window-created', (_event, win) => {
      enhanceMacBrowserWindow(win, { platform });
    });
  }

  // Enhance any BrowserWindow instances that may already exist.
  if (BrowserWindow && typeof BrowserWindow.getAllWindows === 'function') {
    for (const existingWin of BrowserWindow.getAllWindows()) {
      enhanceMacBrowserWindow(existingWin, { platform });
    }
  }

  if (ipcMain) {
    // Synchronous IPC channel for sandboxed preload.js to fetch main-world shim code
    // without needing fs/path inside the renderer sandbox.
    const syncChannel = 'openvaim:macos-get-renderer-shims';
    if (typeof ipcMain.removeAllListeners === 'function') {
      ipcMain.removeAllListeners(syncChannel);
    }
    if (typeof ipcMain.on === 'function') {
      ipcMain.on(syncChannel, (event) => {
        const { shimCode, panelCode } = loadRendererShimSources();
        event.returnValue = {
          ok: true,
          fullscreenMode,
          arch: process.arch,
          shimCode,
          panelCode
        };
      });
    }

    if (typeof ipcMain.handle === 'function') {
      const safeHandle = (channel, handler) => {
        if (typeof ipcMain.removeHandler === 'function') {
          try { ipcMain.removeHandler(channel); } catch (_) {}
        }
        ipcMain.handle(channel, handler);
      };

      const resolveWin = (event) => {
        if (BrowserWindow && event && event.sender && typeof BrowserWindow.fromWebContents === 'function') {
          const w = BrowserWindow.fromWebContents(event.sender);
          if (w) return enhanceMacBrowserWindow(w, { platform });
        }
        if (BrowserWindow && typeof BrowserWindow.getAllWindows === 'function') {
          const first = BrowserWindow.getAllWindows()[0];
          if (first) return enhanceMacBrowserWindow(first, { platform });
        }
        return null;
      };

      safeHandle('openvaim:macos-toggle-fullscreen', (event) => {
        const win = resolveWin(event);
        if (!win) return { ok: false, isFullScreen: false };
        const next = !win.isFullScreen();
        win.setFullScreen(next);
        return { ok: true, isFullScreen: win.isFullScreen(), fullscreenMode };
      });

      safeHandle('openvaim:macos-set-fullscreen', (event, flag) => {
        const win = resolveWin(event);
        if (!win) return { ok: false, isFullScreen: false };
        win.setFullScreen(Boolean(flag));
        return { ok: true, isFullScreen: win.isFullScreen(), fullscreenMode };
      });

      safeHandle('openvaim:macos-get-fullscreen-state', (event) => {
        const win = resolveWin(event);
        return {
          ok: true,
          isFullScreen: win ? win.isFullScreen() : false,
          fullscreenMode
        };
      });

      safeHandle('openvaim:macos-set-fullscreen-mode', (event, nextMode) => {
        const win = resolveWin(event);
        const wasFs = win ? win.isFullScreen() : false;
        if (win && wasFs) {
          win.setFullScreen(false);
        }
        const updated = setFullscreenMode(nextMode);
        if (win && wasFs) {
          win.setFullScreen(true);
        }
        return {
          ok: true,
          fullscreenMode: updated,
          isFullScreen: win ? win.isFullScreen() : false
        };
      });

      safeHandle('openvaim:macos-get-display-info', (event) => {
        const win = resolveWin(event);
        return getDisplayDiagnostics({ screen, BrowserWindow, targetWindow: win });
      });
    }
  }

  return { registered: true, fullscreenMode };
}

module.exports = {
  loadRendererShimSources,
  getFullscreenMode,
  setFullscreenMode,
  enhanceMacBrowserWindow,
  getDisplayDiagnostics,
  registerStep2WindowAndIpcHooks
};
