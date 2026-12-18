'use strict';

/**
 * Step 1 (open-aim macOS port): Native macOS Application Menu & App Lifecycle.
 *
 * Crucial Electron-on-macOS details handled here:
 *  1. On Windows, calling `Menu.setApplicationMenu(null)` hides the ugly window
 *     menu bar. On macOS, calling `Menu.setApplicationMenu(null)` DISABLES
 *     Cmd+C, Cmd+V, Cmd+X, Cmd+A, Cmd+Z, and Cmd+Q across all text inputs
 *     (breaking playlist PL- share codes, Workshop scenario codes, crosshair
 *     imports, and Studio forms).
 *  2. We install a clean native macOS menu with standard App & Edit roles while
 *     deliberately OMITTING Cmd+R / Cmd+W page-reload/close accelerators so
 *     players cannot accidentally reload the round mid-firefight.
 *  3. Coordinates clean exit & local HTTP server port (8000) release on quit.
 */

function buildMacApplicationMenu(electronApp, Menu) {
  const appName = (electronApp && electronApp.name) || 'openVaim';
  const isDev = !electronApp || !electronApp.isPackaged;

  const viewSubmenu = [
    {
      label: 'Toggle Full Screen',
      accelerator: 'Control+Command+F',
      click: (_item, focusedWindow) => {
        if (focusedWindow && typeof focusedWindow.setFullScreen === 'function') {
          focusedWindow.setFullScreen(!focusedWindow.isFullScreen());
        }
      }
    }
  ];
  if (isDev) {
    viewSubmenu.push(
      { type: 'separator' },
      { role: 'toggleDevTools', accelerator: 'Alt+Command+I' }
    );
  }

  const template = [
    {
      label: appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: viewSubmenu
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' }
      ]
    }
  ];

  return Menu.buildFromTemplate(template);
}

function installMacMenuGuard(electronApp, Menu) {
  if (process.platform !== 'darwin' || !Menu) return;

  const macMenu = buildMacApplicationMenu(electronApp, Menu);
  Menu.setApplicationMenu(macMenu);

  // Guard against upstream main.js calling Menu.setApplicationMenu(null) later
  // during app.whenReady(), which would silently break Cmd+C / Cmd+V on macOS.
  if (!Menu.__openvaimMacGuarded) {
    const origSetAppMenu = Menu.setApplicationMenu.bind(Menu);
    Menu.setApplicationMenu = function guardedSetApplicationMenu(menu) {
      if (menu === null && process.platform === 'darwin') {
        return origSetAppMenu(buildMacApplicationMenu(electronApp, Menu));
      }
      return origSetAppMenu(menu);
    };
    Menu.__openvaimMacGuarded = true;
  }
}

function registerMacLifecycleHooks({ electronApp, BrowserWindow, onRecreateWindow }) {
  if (process.platform !== 'darwin' || !electronApp) return;

  electronApp.on('activate', () => {
    const openWindows = BrowserWindow && typeof BrowserWindow.getAllWindows === 'function'
      ? BrowserWindow.getAllWindows()
      : [];
    if (openWindows.length > 0) {
      const mainWin = openWindows[0];
      if (mainWin.isMinimized()) mainWin.restore();
      mainWin.show();
      mainWin.focus();
    } else if (typeof onRecreateWindow === 'function') {
      onRecreateWindow();
    }
  });

  // Unless OPENVAIM_KEEP_DOCK_ALIVE=1 is explicitly requested, quit cleanly when
  // the game window closes so the loopback server on 127.0.0.1:8000 and single-instance
  // lock release immediately (matching desktop games on macOS).
  if (process.env.OPENVAIM_KEEP_DOCK_ALIVE !== '1') {
    electronApp.on('window-all-closed', () => {
      electronApp.quit();
    });
  }
}

module.exports = {
  buildMacApplicationMenu,
  installMacMenuGuard,
  registerMacLifecycleHooks
};
