/* [open-aim-macos-step3] */
const macPackaged = require('./macos-packaged-runtime.cjs');
'use strict';

/**
 * Step 1 Entrypoint: open-aim macOS Core Runtime Bootstrap.
 *
 * Safe to require at the very top of `app/main.js` on all operating systems:
 * on Windows & Linux it leaves native behavior untouched while exporting
 * cross-platform helpers.
 */

const macPaths = require('./macos-paths.cjs');
const macLifecycle = require('./macos-lifecycle.cjs');
const macValorantImport = require('./macos-valorant-import.cjs');
const macUpdaterGuard = require('./macos-updater-guard.cjs');
/* [open-aim-macos-step2] */
const macStep2 = require('./step2-index.cjs');

let initialized = false;

function initMacOSCoreRuntime(electronModules = {}, options = {}) {
  if (initialized) return getRuntimeApi();

  let electron = electronModules;
  if (!electron || (!electron.app && !electron.Menu)) {
    try {
      electron = require('electron');
    } catch (_) {
      electron = {};
    }
  }

  const { app, Menu, BrowserWindow, dialog, shell, ipcMain } = electron;

  // 1. Ensure APPDATA & LOCALAPPDATA fallbacks exist immediately before
  //    backups.js or VALORANT settings importer evaluate module-top paths.
  macPaths.ensureEnvFallbacks(app);
  macPackaged.initMacOSPackagedRuntime(electron, options);

  if (process.platform === 'darwin') {
    // 2. Ensure AimTrainer-Backups exists in ~/Library/Application Support.
    macPaths.getBackupsDir(app);

    // 3. Stage any RiotUserSettings.ini found in Downloads/Desktop/Bottles.
    try {
      macValorantImport.autoStageExistingValorantSettings(app);
    } catch (err) {
      console.warn('[openVaim macOS] Auto-stage VALORANT settings skipped:', err && err.message);
    }

    // 4. Register IPC file-picker bridge for manual RiotUserSettings.ini import.
    macValorantImport.registerValorantImportIpc({
      ipcMain,
      dialog,
      BrowserWindow,
      electronApp: app
    });

    // 5. Intercept Windows .exe installer invocations cleanly.
    macUpdaterGuard.installMacUpdaterGuard({
      shell,
      dialog,
      releasesUrl: options.releasesUrl
    });

    // 6. Install native macOS menu (preserving Cmd+C/Cmd+V/Cmd+Q) & lifecycle hooks.
    if (app && typeof app.whenReady === 'function') {
      if (app.isReady()) {
        macLifecycle.installMacMenuGuard(app, Menu);
      } else {
        // Install guard immediately so early Menu.setApplicationMenu(null) is caught,
        // then apply full template once Electron app is ready.
        if (Menu && !Menu.__openvaimMacGuarded) {
          const orig = Menu.setApplicationMenu.bind(Menu);
          Menu.setApplicationMenu = function earlyGuard(menu) {
            if (menu === null && process.platform === 'darwin') return;
            return orig(menu);
          };
          Menu.__openvaimMacGuarded = true;
        }
        app.whenReady().then(() => {
          Menu.__openvaimMacGuarded = false;
          macLifecycle.installMacMenuGuard(app, Menu);
        }).catch(() => {});
      }
      macLifecycle.registerMacLifecycleHooks({
        electronApp: app,
        BrowserWindow,
        onRecreateWindow: options.onRecreateWindow
      });
    }
  }

  macStep2.initMacOSInputAndDisplay(electron, options);
  initialized = true;
  return getRuntimeApi();
}

function getRuntimeApi() {
  return {
    isDarwin: macPaths.isDarwin(),
    paths: macPaths,
    lifecycle: macLifecycle,
    valorantImport: macValorantImport,
    updaterGuard: macUpdaterGuard
  };
}

module.exports = {
  ...macPackaged,
  initMacOSCoreRuntime,
  getRuntimeApi,
  ...macPaths,
  ...macLifecycle,
  ...macValorantImport,
  ...macUpdaterGuard,
  ...macStep2
};
