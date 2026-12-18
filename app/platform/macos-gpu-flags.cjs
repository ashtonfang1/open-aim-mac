'use strict';

/**
 * Step 2 (open-aim macOS port): Main-process Chromium GPU, ANGLE Metal,
 * ProMotion / Uncapped Frame Pacing, Overscroll, and App-Nap Prevention.
 *
 * Must run BEFORE `app.whenReady()` so Chromium picks up command-line switches.
 */

let flagsApplied = false;
let activePowerBlockerId = null;

function appendSwitchSafe(commandLine, name, value) {
  if (!commandLine || typeof commandLine.appendSwitch !== 'function') return false;
  if (typeof commandLine.hasSwitch === 'function' && commandLine.hasSwitch(name)) {
    return false;
  }
  if (value !== undefined && value !== null && value !== '') {
    commandLine.appendSwitch(name, String(value));
  } else {
    commandLine.appendSwitch(name);
  }
  return true;
}

function appendDisabledFeatures(commandLine, featuresToDisable) {
  if (!commandLine || typeof commandLine.appendSwitch !== 'function') return;
  let existing = '';
  if (typeof commandLine.getSwitchValue === 'function') {
    existing = commandLine.getSwitchValue('disable-features') || '';
  }
  const merged = new Set(
    existing
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
  for (const feat of featuresToDisable) {
    merged.add(feat);
  }
  commandLine.appendSwitch('disable-features', Array.from(merged).join(','));
}

function applyMacGpuAndSchedulerFlags(electronApp, env = process.env, platform = process.platform) {
  if (platform !== 'darwin') {
    return { applied: false, reason: 'not-darwin', switches: [] };
  }
  if (flagsApplied) {
    return { applied: true, alreadyApplied: true, switches: [] };
  }

  const commandLine = electronApp && electronApp.commandLine;
  if (!commandLine) {
    return { applied: false, reason: 'no-command-line-api', switches: [] };
  }

  const appliedSwitches = [];
  const add = (sw, val) => {
    if (appendSwitchSafe(commandLine, sw, val)) {
      appliedSwitches.push(val !== undefined ? `${sw}=${val}` : sw);
    }
  };

  // 1. GPU & ANGLE Metal backend tuning for Apple Silicon (M1-M4+) & dual-GPU Intel Macs.
  if (env.OPENVAIM_MAC_SAFE_GPU !== '1') {
    const angleBackend = env.OPENVAIM_MAC_ANGLE_BACKEND || 'metal';
    add('use-angle', angleBackend);
    add('force_high_performance_gpu');
    add('enable-gpu-rasterization');
    add('enable-zero-copy');
    add('ignore-gpu-blocklist');
  }

  // 2. Prevent macOS App Nap & renderer timer throttling during rounds / worker mode.
  add('disable-renderer-backgrounding');
  add('disable-background-timer-throttling');
  add('disable-backgrounding-occluded-windows');

  // 3. Frame pacing: allow >60/120 Hz uncapped rendering in openVaim Video Settings.
  //    Users who want strict ProMotion / CoreAnimation VSync can set OPENVAIM_MAC_VSYNC=1.
  if (env.OPENVAIM_MAC_VSYNC !== '1') {
    add('disable-frame-rate-limit');
    if (env.OPENVAIM_MAC_DISABLE_GPU_VSYNC === '1') {
      add('disable-gpu-vsync');
    }
  }

  // 4. Disable two-finger trackpad back/forward swipe history navigation so
  //    trackpad swipes in the Lobby or Studio 3D editor never unload the page.
  appendDisabledFeatures(commandLine, [
    'OverscrollHistoryNavigation',
    'CalculateNativeWinOcclusion'
  ]);
  appliedSwitches.push('disable-features+=OverscrollHistoryNavigation,CalculateNativeWinOcclusion');

  // 5. Consistent sRGB color profile if requested (avoids washed-out VALORANT UI highlights on P3 displays when desired).
  if (env.OPENVAIM_MAC_FORCE_SRGB === '1') {
    add('force-color-profile', 'srgb');
  }

  flagsApplied = true;
  return { applied: true, switches: appliedSwitches };
}

/**
 * Starts an Electron powerSaveBlocker ('prevent-app-suspension') so macOS
 * App Nap never downclocks Web Workers or audio timers during long playlists.
 */
function installMacAppNapBlocker({ electronApp, powerSaveBlocker }, platform = process.platform) {
  if (platform !== 'darwin' || !electronApp || !powerSaveBlocker) {
    return { active: false };
  }

  const startBlocker = () => {
    if (activePowerBlockerId !== null && powerSaveBlocker.isStarted(activePowerBlockerId)) {
      return activePowerBlockerId;
    }
    try {
      activePowerBlockerId = powerSaveBlocker.start('prevent-app-suspension');
    } catch (_) {
      activePowerBlockerId = null;
    }
    return activePowerBlockerId;
  };

  const stopBlocker = () => {
    if (activePowerBlockerId !== null) {
      try {
        if (powerSaveBlocker.isStarted(activePowerBlockerId)) {
          powerSaveBlocker.stop(activePowerBlockerId);
        }
      } catch (_) {}
      activePowerBlockerId = null;
    }
  };

  if (typeof electronApp.isReady === 'function' && electronApp.isReady()) {
    startBlocker();
  } else if (typeof electronApp.whenReady === 'function') {
    electronApp.whenReady().then(startBlocker).catch(() => {});
  }

  if (typeof electronApp.on === 'function') {
    electronApp.on('will-quit', stopBlocker);
  }

  return {
    active: activePowerBlockerId !== null,
    stop: stopBlocker
  };
}

function resetGpuFlagsStateForTests() {
  flagsApplied = false;
  activePowerBlockerId = null;
}

module.exports = {
  applyMacGpuAndSchedulerFlags,
  installMacAppNapBlocker,
  resetGpuFlagsStateForTests
};
