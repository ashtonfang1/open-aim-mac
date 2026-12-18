'use strict';

/**
 * Step 3 (open-aim macOS port): Packaged `.app` Bundle Runtime Normalizer.
 *
 * When a user launches `openVaim.app` from Finder, Spotlight, or Dock on macOS:
 *  1. macOS sets `process.cwd()` to `/` (the read-only root filesystem) rather
 *     than the application directory. Any relative path lookup against `process.cwd()`
 *     fails with `ENOENT` or `EROFS`.
 *  2. macOS GUI apps inherit a minimal `PATH` (`/usr/bin:/bin:/usr/sbin:/sbin`)
 *     without `/opt/homebrew/bin` or `/usr/local/bin`.
 *  3. Bundled extra resources (`base/`, `site_meta/`, etc.) live under
 *     `openVaim.app/Contents/Resources/` (`process.resourcesPath`), whereas
 *     source-mode runs find them at `../base` relative to `app/`.
 */

const fs = require('fs');
const path = require('path');
const { getUserDataDir } = require('./macos-paths.cjs');

let packagedNormalized = false;

function augmentFinderPath(env = process.env, platform = process.platform) {
  if (platform !== 'darwin' || !env) return env && env.PATH;
  const current = (env.PATH || '/usr/bin:/bin:/usr/sbin:/sbin').split(':').filter(Boolean);
  const extras = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin'];
  for (const extra of extras) {
    if (!current.includes(extra)) {
      current.push(extra);
    }
  }
  env.PATH = current.join(':');
  return env.PATH;
}

function normalizeFinderWorkingDirectory({
  electronApp,
  platform = process.platform,
  currentCwd = process.cwd(),
  resourcesPath = process.resourcesPath,
  chdirFn = process.chdir
} = {}) {
  if (platform !== 'darwin') {
    return { changed: false, cwd: currentCwd };
  }

  // Only relocate when launched from `/` (Finder/Dock launch) or an inaccessible directory.
  if (currentCwd && currentCwd !== '/') {
    return { changed: false, cwd: currentCwd };
  }

  const candidates = [];
  if (resourcesPath && fs.existsSync(resourcesPath)) {
    candidates.push(resourcesPath);
  }
  const userData = getUserDataDir(electronApp);
  if (userData) {
    try {
      fs.mkdirSync(userData, { recursive: true, mode: 0o755 });
      candidates.push(userData);
    } catch (_) {}
  }

  for (const target of candidates) {
    try {
      chdirFn(target);
      return { changed: true, previousCwd: currentCwd, cwd: target };
    } catch (_) {}
  }

  return { changed: false, cwd: currentCwd };
}

/**
 * Resolves a repository-level or bundled asset folder (`base`, `site`, `scenarios`, etc.)
 * seamlessly across both `npm start` (dev) and `openVaim.app` (packaged).
 */
function resolvePackagedOrDevAsset(relativeName, options = {}) {
  const appDir = options.appDir || path.resolve(__dirname, '..');
  const resourcesPath = options.resourcesPath || process.resourcesPath;

  const searchOrder = [
    path.join(appDir, relativeName),
    resourcesPath ? path.join(resourcesPath, relativeName) : null,
    resourcesPath ? path.join(resourcesPath, 'app.asar.unpacked', relativeName) : null,
    path.resolve(appDir, '..', relativeName)
  ].filter(Boolean);

  for (const candidate of searchOrder) {
    try {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    } catch (_) {}
  }

  return searchOrder[0];
}

function initMacOSPackagedRuntime(electronModules = {}, options = {}) {
  if (packagedNormalized && !options.forceReinit) {
    return { initialized: true, alreadyInitialized: true };
  }

  const platform = options.platform || process.platform;
  const electronApp = electronModules.app || null;

  if (platform === 'darwin') {
    augmentFinderPath(options.env || process.env, platform);
    normalizeFinderWorkingDirectory({
      electronApp,
      platform,
      currentCwd: options.currentCwd || process.cwd(),
      resourcesPath: options.resourcesPath || process.resourcesPath,
      chdirFn: options.chdirFn || process.chdir
    });
  }

  packagedNormalized = true;
  return {
    initialized: true,
    resolvePackagedOrDevAsset
  };
}

module.exports = {
  augmentFinderPath,
  normalizeFinderWorkingDirectory,
  resolvePackagedOrDevAsset,
  initMacOSPackagedRuntime
};
