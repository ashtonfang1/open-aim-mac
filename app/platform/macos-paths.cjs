'use strict';

/**
 * Step 1 (open-aim macOS port): Cross-platform paths, %APPDATA% / %LOCALAPPDATA%
 * polyfills for Darwin, and Finder metadata (.DS_Store / ._*) backup guards.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const IGNORED_MAC_METADATA = new Set([
  '.DS_Store',
  '.localized',
  '.Spotlight-V100',
  '.Trashes',
  '.fseventsd',
  'Icon\r'
]);

function isDarwin(platform = process.platform) {
  return platform === 'darwin';
}

function isMacMetadataEntry(entryName) {
  if (!entryName || typeof entryName !== 'string') return false;
  const base = path.basename(entryName);
  return IGNORED_MAC_METADATA.has(base) || base.startsWith('._');
}

function filterValidDirectoryEntries(entries) {
  if (!Array.isArray(entries)) return [];
  return entries.filter((item) => {
    const name = typeof item === 'string' ? item : (item && item.name);
    return Boolean(name) && !isMacMetadataEntry(name);
  });
}

function getAppDataRoot(electronApp, platform = process.platform) {
  if (electronApp && typeof electronApp.getPath === 'function') {
    try {
      return electronApp.getPath('appData');
    } catch (_) {
      // Fall through if called before Electron app paths are initialized.
    }
  }
  const home = os.homedir();
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support');
  }
  if (platform === 'win32') {
    return process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  }
  return process.env.XDG_CONFIG_HOME || path.join(home, '.config');
}

function getLocalAppDataRoot(electronApp, platform = process.platform) {
  const home = os.homedir();
  if (platform === 'darwin') {
    return getAppDataRoot(electronApp, platform);
  }
  if (platform === 'win32') {
    return process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  }
  return process.env.XDG_DATA_HOME || path.join(home, '.local', 'share');
}

/**
 * Upstream open-aim scripts reference process.env.APPDATA (e.g. backups.js ->
 * %APPDATA%\AimTrainer-Backups) and process.env.LOCALAPPDATA (VALORANT config
 * import). On macOS both env vars are undefined, causing path.join(undefined, ...)
 * crashes at startup. Populating safe defaults on non-Windows prevents crashes
 * across all upstream and future modules while keeping Windows untouched.
 */
function ensureEnvFallbacks(electronApp) {
  if (process.platform === 'win32') {
    return {
      APPDATA: process.env.APPDATA,
      LOCALAPPDATA: process.env.LOCALAPPDATA
    };
  }
  if (!process.env.APPDATA) {
    process.env.APPDATA = getAppDataRoot(electronApp);
  }
  if (!process.env.LOCALAPPDATA) {
    process.env.LOCALAPPDATA = getLocalAppDataRoot(electronApp);
  }
  return {
    APPDATA: process.env.APPDATA,
    LOCALAPPDATA: process.env.LOCALAPPDATA
  };
}

function getUserDataDir(electronApp, profileFolderName = 'AimTrainer') {
  if (electronApp && typeof electronApp.getPath === 'function') {
    try {
      const current = electronApp.getPath('userData');
      if (current) return current;
    } catch (_) {
      // Fallback below.
    }
  }
  return path.join(getAppDataRoot(electronApp), profileFolderName);
}

function getBackupsDir(electronApp, backupFolderName = 'AimTrainer-Backups') {
  const dir = path.join(getAppDataRoot(electronApp), backupFolderName);
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
  } catch (_) {
    // Caller handles read-only filesystem errors if any.
  }
  return dir;
}

/**
 * Normalizes accidental Windows backslash joins (e.g. `${APPDATA}\\AimTrainer-Backups`
 * or `scenarios\\foo.json`) on POSIX systems without corrupting URLs.
 */
function normalizeCrossPlatformPath(inputPath, platform = process.platform) {
  if (typeof inputPath !== 'string' || !inputPath) return inputPath;
  if (platform === 'win32') return inputPath;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(inputPath)) return inputPath;
  return path.normalize(inputPath.replace(/\\/g, '/'));
}

module.exports = {
  isDarwin,
  isMacMetadataEntry,
  filterValidDirectoryEntries,
  getAppDataRoot,
  getLocalAppDataRoot,
  ensureEnvFallbacks,
  getUserDataDir,
  getBackupsDir,
  normalizeCrossPlatformPath
};
