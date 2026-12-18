'use strict';

/**
 * Step 1 (open-aim macOS port): Windows .exe self-updater guard for macOS.
 *
 * Upstream open-aim 1.5.x checks GitHub releases for updates. When quick file
 * delta updates are unavailable or inapplicable (e.g. inside a read-only macOS
 * .app bundle), upstream falls back to downloading & launching openVaim-Setup.exe.
 *
 * On macOS:
 *  - Any attempt to spawn or shell.openPath a Windows `.exe` installer is
 *    intercepted cleanly before failing.
 *  - Release asset resolution prefers macOS artifacts (.dmg / -mac.zip matching
 *    process.arch arm64 or x64) when present, or opens the GitHub Release page
 *    in the user's default browser.
 */

const childProcess = require('child_process');

const DEFAULT_RELEASES_URL = 'https://github.com/unkwsr/open-aim/releases/latest';

function isWindowsExecutablePath(target) {
  if (typeof target !== 'string') return false;
  const cleaned = target.trim().replace(/^["']|["']$/g, '');
  return /\.exe(\s|$|\?)/i.test(cleaned) || /openVaim-Setup\.exe/i.test(cleaned);
}

function pickMacReleaseAsset(assets, arch = process.arch) {
  if (!Array.isArray(assets)) return null;
  const archTokens = arch === 'arm64'
    ? ['arm64', 'aarch64', 'apple-silicon', 'universal']
    : ['x64', 'x86_64', 'intel', 'universal'];

  const macAssets = assets.filter((asset) => {
    const name = String((asset && asset.name) || '').toLowerCase();
    return (
      name.endsWith('.dmg') ||
      (name.endsWith('.zip') && (name.includes('mac') || name.includes('darwin') || name.includes('osx')))
    );
  });

  if (macAssets.length === 0) return null;

  // Prefer arch-matched DMG first, then arch-matched ZIP, then any macOS asset.
  const archDmg = macAssets.find((a) => {
    const n = a.name.toLowerCase();
    return n.endsWith('.dmg') && archTokens.some((tok) => n.includes(tok));
  });
  if (archDmg) return archDmg;

  const anyDmg = macAssets.find((a) => a.name.toLowerCase().endsWith('.dmg'));
  if (anyDmg) return anyDmg;

  const archZip = macAssets.find((a) => {
    const n = a.name.toLowerCase();
    return archTokens.some((tok) => n.includes(tok));
  });
  return archZip || macAssets[0];
}

function handleBlockedWindowsInstaller({ target, shell, dialog, releasesUrl = DEFAULT_RELEASES_URL }) {
  const url = releasesUrl || DEFAULT_RELEASES_URL;
  console.warn(
    `[openVaim macOS] Blocked execution of Windows installer on macOS: ${target}. Redirecting to ${url}`
  );

  if (dialog && typeof dialog.showMessageBox === 'function') {
    dialog.showMessageBox({
      type: 'info',
      buttons: ['Open Releases Page', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'openVaim Update Available',
      message: 'Windows installer (.exe) cannot run directly on macOS.',
      detail: 'Open the GitHub Releases page to download the latest macOS build or pull updates from source.'
    }).then((res) => {
      if (res.response === 0 && shell && typeof shell.openExternal === 'function') {
        shell.openExternal(url).catch(() => {});
      }
    }).catch(() => {});
  } else if (shell && typeof shell.openExternal === 'function') {
    shell.openExternal(url).catch(() => {});
  }
}

/**
 * Installs lightweight runtime guards on child_process.spawn / execFile and
 * Electron shell.openPath on Darwin so upstream updater code can never crash
 * trying to execute openVaim-Setup.exe.
 */
let guardInstalled = false;

function installMacUpdaterGuard({ shell, dialog, releasesUrl = DEFAULT_RELEASES_URL } = {}) {
  if (process.platform !== 'darwin' || guardInstalled) {
    return { installed: guardInstalled };
  }
  guardInstalled = true;

  const origSpawn = childProcess.spawn;
  childProcess.spawn = function patchedSpawn(command, args, options) {
    if (isWindowsExecutablePath(command)) {
      handleBlockedWindowsInstaller({ target: command, shell, dialog, releasesUrl });
      // Return a harmless no-op child stub so upstream `.on('error')` / `.unref()` chains don't throw.
      const EventEmitter = require('events');
      const stub = new EventEmitter();
      stub.pid = 0;
      stub.unref = () => stub;
      stub.kill = () => false;
      stub.stdout = null;
      stub.stderr = null;
      process.nextTick(() => stub.emit('exit', 0, null));
      return stub;
    }
    return origSpawn.call(this, command, args, options);
  };

  const origExecFile = childProcess.execFile;
  childProcess.execFile = function patchedExecFile(file, args, options, callback) {
    if (isWindowsExecutablePath(file)) {
      handleBlockedWindowsInstaller({ target: file, shell, dialog, releasesUrl });
      const cb = typeof args === 'function'
        ? args
        : (typeof options === 'function' ? options : callback);
      if (typeof cb === 'function') {
        process.nextTick(() => cb(null, '', ''));
      }
      return null;
    }
    return origExecFile.call(this, file, args, options, callback);
  };

  if (shell && typeof shell.openPath === 'function') {
    const origOpenPath = shell.openPath.bind(shell);
    shell.openPath = async function patchedOpenPath(targetPath) {
      if (isWindowsExecutablePath(targetPath)) {
        handleBlockedWindowsInstaller({ target: targetPath, shell, dialog, releasesUrl });
        return '';
      }
      return origOpenPath(targetPath);
    };
  }

  return { installed: true };
}

module.exports = {
  DEFAULT_RELEASES_URL,
  isWindowsExecutablePath,
  pickMacReleaseAsset,
  installMacUpdaterGuard
};
