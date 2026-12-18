'use strict';

/**
 * Step 1 (open-aim macOS port): VALORANT RiotUserSettings.ini bridge for macOS.
 *
 * Upstream open-aim imports sensitivity, ADS/scope multipliers, crosshair, and
 * keybinds by scanning %LOCALAPPDATA%\VALORANT\Saved\Config\*\Windows\RiotUserSettings.ini.
 *
 * Because VALORANT does not run natively on macOS:
 *  1. We scan common macOS locations where a player may have placed or synced
 *     their RiotUserSettings.ini (Downloads, AimTrainer/valorant-import, CrossOver,
 *     Whisky, Parallels shared folders).
 *  2. Whenever a RiotUserSettings.ini is found or manually chosen via a native
 *     macOS file dialog, we stage a copy into:
 *       <LOCALAPPDATA>/VALORANT/Saved/Config/MacImport/Windows/RiotUserSettings.ini
 *     and .../WindowsClient/RiotUserSettings.ini
 *     so upstream open-aim's existing parser, preview UI, backup, and Undo work
 *     without modifying upstream's INI parsing rules.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { getLocalAppDataRoot, getAppDataRoot } = require('./macos-paths.cjs');

const STAGED_RIOT_ID = 'mac-imported-profile';

function getStagedConfigTargets(electronApp) {
  const localRoot = getLocalAppDataRoot(electronApp);
  const baseConfigDir = path.join(localRoot, 'VALORANT', 'Saved', 'Config', STAGED_RIOT_ID);
  return [
    path.join(baseConfigDir, 'Windows', 'RiotUserSettings.ini'),
    path.join(baseConfigDir, 'WindowsClient', 'RiotUserSettings.ini')
  ];
}

function looksLikeRiotUserSettings(content) {
  if (typeof content !== 'string' || content.trim().length === 0) return false;
  return (
    content.includes('[/Script/ShooterGame.ShooterGameUserSettings]') ||
    content.includes('EAimSensitivity') ||
    content.includes('MouseSensitivity') ||
    content.includes('Crosshair') ||
    content.includes('ActionMappings')
  );
}

function stageIniContent(content, electronApp) {
  if (!looksLikeRiotUserSettings(content)) {
    return {
      ok: false,
      reason: 'File does not look like a VALORANT RiotUserSettings.ini file.'
    };
  }
  const targets = getStagedConfigTargets(electronApp);
  for (const target of targets) {
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
    fs.writeFileSync(target, content, 'utf8');
  }
  return {
    ok: true,
    stagedPaths: targets
  };
}

function stageIniFile(sourceFilePath, electronApp) {
  if (!sourceFilePath || !fs.existsSync(sourceFilePath)) {
    return { ok: false, reason: 'Source RiotUserSettings.ini does not exist.' };
  }
  const content = fs.readFileSync(sourceFilePath, 'utf8');
  const res = stageIniContent(content, electronApp);
  return { ...res, sourceFilePath };
}

function walkForIniFiles(rootDir, maxDepth = 5, currentDepth = 0, found = []) {
  if (currentDepth > maxDepth || !rootDir) return found;
  let entries;
  try {
    if (!fs.existsSync(rootDir)) return found;
    entries = fs.readdirSync(rootDir, { withFileTypes: true });
  } catch (_) {
    return found;
  }

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(rootDir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === 'riotusersettings.ini') {
      found.push(full);
    } else if (entry.isDirectory() && currentDepth < maxDepth) {
      walkForIniFiles(full, maxDepth, currentDepth + 1, found);
    }
  }
  return found;
}

function findCandidateIniFilesMac(electronApp) {
  const home = os.homedir();
  const appData = getAppDataRoot(electronApp);

  const directDropPaths = [
    path.join(appData, 'AimTrainer', 'valorant-import', 'RiotUserSettings.ini'),
    path.join(appData, 'openVaim', 'valorant-import', 'RiotUserSettings.ini'),
    path.join(home, 'Downloads', 'RiotUserSettings.ini'),
    path.join(home, 'Desktop', 'RiotUserSettings.ini')
  ];

  const candidates = [];
  for (const p of directDropPaths) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) {
        candidates.push(p);
      }
    } catch (_) {
      // Ignore inaccessible paths.
    }
  }

  const bottleRoots = [
    path.join(home, 'Library', 'Application Support', 'CrossOver', 'Bottles'),
    path.join(home, 'Library', 'Containers', 'com.isaacmarovitz.Whisky', 'Bottles')
  ];

  for (const bottleRoot of bottleRoots) {
    walkForIniFiles(bottleRoot, 7, 0, candidates);
  }

  // Sort newest mtime first.
  return candidates.sort((a, b) => {
    try {
      return fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs;
    } catch (_) {
      return 0;
    }
  });
}

/**
 * Automatically checks if a user dropped RiotUserSettings.ini into Downloads,
 * Desktop, AimTrainer/valorant-import, or a Wine bottle, and stages it so
 * upstream VALORANT import discovers it immediately.
 */
function autoStageExistingValorantSettings(electronApp) {
  if (process.platform !== 'darwin') return { staged: false, reason: 'not-darwin' };

  const existingTargets = getStagedConfigTargets(electronApp);
  if (existingTargets.some((t) => fs.existsSync(t))) {
    return { staged: true, alreadyPresent: true, stagedPaths: existingTargets };
  }

  const candidates = findCandidateIniFilesMac(electronApp);
  for (const candidate of candidates) {
    try {
      const result = stageIniFile(candidate, electronApp);
      if (result.ok) {
        return { staged: true, sourceFilePath: candidate, stagedPaths: result.stagedPaths };
      }
    } catch (_) {
      // Try next candidate.
    }
  }

  return { staged: false, reason: 'no-candidate-found' };
}

/**
 * Opens a native macOS file picker so the player can select RiotUserSettings.ini
 * copied from a Windows PC, stages it into the synthetic VALORANT config folder,
 * and returns the staged metadata.
 */
async function promptAndStageValorantIni({ dialog, browserWindow, electronApp }) {
  if (!dialog || typeof dialog.showOpenDialog !== 'function') {
    return { ok: false, reason: 'Electron dialog API unavailable.' };
  }

  const opts = {
    title: 'Select VALORANT RiotUserSettings.ini',
    message: 'Pick a RiotUserSettings.ini file copied from your Windows PC (%LOCALAPPDATA%\\VALORANT\\Saved\\Config\\...\\Windows\\RiotUserSettings.ini)',
    properties: ['openFile'],
    filters: [
      { name: 'VALORANT Settings (.ini)', extensions: ['ini'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  };

  const result = browserWindow
    ? await dialog.showOpenDialog(browserWindow, opts)
    : await dialog.showOpenDialog(opts);

  if (result.canceled || !result.filePaths || result.filePaths.length === 0) {
    return { ok: false, canceled: true };
  }

  return stageIniFile(result.filePaths[0], electronApp);
}

function registerValorantImportIpc({ ipcMain, dialog, BrowserWindow, electronApp }) {
  if (!ipcMain || typeof ipcMain.handle !== 'function') return;
  const channel = 'openvaim:macos-pick-valorant-ini';
  try {
    ipcMain.removeHandler(channel);
  } catch (_) {
    // Ignore if not previously registered.
  }
  ipcMain.handle(channel, async (event) => {
    const win = BrowserWindow && event && event.sender
      ? BrowserWindow.fromWebContents(event.sender)
      : null;
    return promptAndStageValorantIni({ dialog, browserWindow: win, electronApp });
  });
}

module.exports = {
  getStagedConfigTargets,
  looksLikeRiotUserSettings,
  stageIniContent,
  stageIniFile,
  findCandidateIniFilesMac,
  autoStageExistingValorantSettings,
  promptAndStageValorantIni,
  registerValorantImportIpc
};
