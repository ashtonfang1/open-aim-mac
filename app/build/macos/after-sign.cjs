'use strict';

/**
 * Step 3 (open-aim macOS port): electron-builder `afterSign` hook.
 *
 * Handles two modes cleanly on macOS:
 *  1. Unsigned / Community Builds (no `CSC_LINK` certificate configured):
 *     Apple Silicon (`arm64`) kernels reject Mach-O bundles with missing or
 *     mismatched nested framework/helper signatures. We sign nested binaries,
 *     Frameworks, and Helper `.app` bundles inside-out with an ad-hoc identity (`-`)
 *     and V8/Worker entitlements (`entitlements.mac.plist` / `entitlements.mac.inherit.plist`).
 *  2. Developer ID Signed Builds (`CSC_LINK` + Apple notarization env vars present):
 *     Submits the signed `.app` for Apple Notarization via `@electron/notarize`
 *     (if installed) or `xcrun notarytool` + `xcrun stapler`.
 */

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

// Mach-O files without a .dylib/.so/.node extension (Electron's app_shim_loader,
// chrome_crashpad_handler, Squirrel's ShipIt, and helper main executables) must be signed
// before the framework/helper bundle that contains them.
function isMachOFile(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(4);
    if (fs.readSync(fd, head, 0, 4, 0) < 4) return false;
    const magic = head.readUInt32BE(0);
    return new Set([
      0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe,
      0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca
    ]).has(magic);
  } catch (_) {
    return false;
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch (_) {}
    }
  }
}

function collectNestedSignTargets(appBundlePath) {
  const frameworksDir = path.join(appBundlePath, 'Contents', 'Frameworks');
  const dylibsAndBins = [];
  const helperApps = [];
  const frameworks = [];

  function walk(currentDir) {
    if (!fs.existsSync(currentDir)) return;
    let entries;
    try {
      entries = fs.readdirSync(currentDir, { withFileTypes: true });
    } catch (_) {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isSymbolicLink()) continue;

      if (entry.isDirectory()) {
        if (entry.name.endsWith('.app')) {
          // Recurse inside Helper .app first so its nested binaries get signed before the Helper .app itself
          walk(path.join(fullPath, 'Contents'));
          helperApps.push(fullPath);
        } else if (entry.name.endsWith('.framework')) {
          walk(fullPath);
          frameworks.push(fullPath);
        } else {
          walk(fullPath);
        }
      } else if (entry.isFile()) {
        if (/\.(dylib|so|node)$/i.test(entry.name) || isMachOFile(fullPath)) {
          dylibsAndBins.push(fullPath);
        }
      }
    }
  }

  walk(frameworksDir);
  return {
    dylibsAndBins,
    frameworks,
    helperApps,
    mainApp: appBundlePath
  };
}

function runAdHocSign(appBundlePath, options = {}) {
  const dryRun = Boolean(options.dryRun);
  const mainEntitlements = options.mainEntitlements ||
    path.join(__dirname, 'entitlements.mac.plist');
  const inheritEntitlements = options.inheritEntitlements ||
    path.join(__dirname, 'entitlements.mac.inherit.plist');

  const plan = collectNestedSignTargets(appBundlePath);
  const commands = [];

  for (const binPath of plan.dylibsAndBins) {
    commands.push(['--force', '--sign', '-', '--timestamp=none', binPath]);
  }
  for (const fwPath of plan.frameworks) {
    commands.push(['--force', '--sign', '-', '--timestamp=none', fwPath]);
  }
  for (const helperPath of plan.helperApps) {
    const args = ['--force', '--sign', '-', '--timestamp=none'];
    if (fs.existsSync(inheritEntitlements)) {
      args.push('--entitlements', inheritEntitlements);
    }
    args.push(helperPath);
    commands.push(args);
  }

  const mainArgs = ['--force', '--sign', '-', '--timestamp=none'];
  if (fs.existsSync(mainEntitlements)) {
    mainArgs.push('--entitlements', mainEntitlements);
  }
  mainArgs.push(plan.mainApp);
  commands.push(mainArgs);

  if (!dryRun && process.platform === 'darwin') {
    for (const args of commands) {
      execFileSync('codesign', args, { stdio: 'inherit' });
    }
  }

  return { mode: 'adhoc', commandsCount: commands.length, commands };
}

async function maybeNotarizeSignedApp(appBundlePath) {
  const hasAppleIdCreds = Boolean(
    process.env.APPLE_ID &&
    process.env.APPLE_APP_SPECIFIC_PASSWORD &&
    process.env.APPLE_TEAM_ID
  );
  const hasApiKeyCreds = Boolean(
    process.env.APPLE_API_KEY &&
    process.env.APPLE_API_KEY_ID &&
    process.env.APPLE_API_ISSUER
  );

  if (!hasAppleIdCreds && !hasApiKeyCreds) {
    console.log('[openVaim macOS afterSign] Developer ID signed (no notarization credentials in env; skipping notarize).');
    return { mode: 'signed-no-notarize' };
  }

  // Prefer @electron/notarize if installed in app/node_modules
  try {
    const { notarize } = require('@electron/notarize');
    const appName = path.basename(appBundlePath, '.app');
    const opts = hasApiKeyCreds
      ? {
          appPath: appBundlePath,
          appleApiKey: process.env.APPLE_API_KEY,
          appleApiKeyId: process.env.APPLE_API_KEY_ID,
          appleApiIssuer: process.env.APPLE_API_ISSUER
        }
      : {
          appPath: appBundlePath,
          appleId: process.env.APPLE_ID,
          appleIdPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD,
          teamId: process.env.APPLE_TEAM_ID
        };
    console.log(`[openVaim macOS afterSign] Submitting ${appName}.app for Apple notarization via @electron/notarize...`);
    await notarize(opts);
    console.log(`[openVaim macOS afterSign] Notarization complete for ${appName}.app.`);
    return { mode: 'notarized-electron-notarize' };
  } catch (err) {
    if (err && err.code !== 'MODULE_NOT_FOUND') {
      throw err;
    }
  }

  // Fallback to macOS built-in `xcrun notarytool` + `xcrun stapler` (Xcode 14+)
  if (process.platform === 'darwin') {
    const zipTmp = `${appBundlePath}.notarize.zip`;
    try {
      execFileSync('ditto', ['-c', '-k', '--keepParent', appBundlePath, zipTmp], { stdio: 'inherit' });
      const submitArgs = ['notarytool', 'submit', zipTmp, '--wait'];
      if (hasApiKeyCreds) {
        submitArgs.push(
          '--key', process.env.APPLE_API_KEY,
          '--key-id', process.env.APPLE_API_KEY_ID,
          '--issuer', process.env.APPLE_API_ISSUER
        );
      } else {
        submitArgs.push(
          '--apple-id', process.env.APPLE_ID,
          '--password', process.env.APPLE_APP_SPECIFIC_PASSWORD,
          '--team-id', process.env.APPLE_TEAM_ID
        );
      }
      console.log('[openVaim macOS afterSign] Submitting bundle via xcrun notarytool...');
      execFileSync('xcrun', submitArgs, { stdio: 'inherit' });
      execFileSync('xcrun', ['stapler', 'staple', appBundlePath], { stdio: 'inherit' });
      console.log('[openVaim macOS afterSign] Notarized and stapled successfully.');
      return { mode: 'notarized-notarytool' };
    } finally {
      try { fs.rmSync(zipTmp, { force: true }); } catch (_) {}
    }
  }

  return { mode: 'skipped' };
}

async function afterSignHook(context) {
  if (!context || context.electronPlatformName !== 'darwin') {
    return;
  }

  const appName = context.packager && context.packager.appInfo
    ? context.packager.appInfo.productFilename
    : 'openVaim';
  const appBundlePath = path.join(context.appOutDir, `${appName}.app`);

  if (!fs.existsSync(appBundlePath)) {
    console.warn(`[openVaim macOS afterSign] Bundle not found at ${appBundlePath}; skipping.`);
    return;
  }

  const hasDeveloperCert = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);
  if (!hasDeveloperCert) {
    // build-mac.mjs passes `mac.identity: "-"` for unsigned builds, so electron-builder / osx-sign has
    // already signed every nested binary with the entitlements. Do not strip that with a second pass.
    const configuredIdentity =
      (context.packager && context.packager.platformSpecificBuildOptions && context.packager.platformSpecificBuildOptions.identity) ||
      (context.packager && context.packager.config && context.packager.config.mac && context.packager.config.mac.identity);
    if (configuredIdentity === '-') {
      console.log('[openVaim macOS afterSign] electron-builder already applied the ad-hoc signature (mac.identity="-"); skipping duplicate pass.');
      return;
    }
    if (process.platform === 'darwin') {
      console.log(`[openVaim macOS afterSign] Applying inside-out ad-hoc signature & V8 entitlements to ${path.basename(appBundlePath)}...`);
      runAdHocSign(appBundlePath);
    }
    return;
  }

  await maybeNotarizeSignedApp(appBundlePath);
}

afterSignHook.collectNestedSignTargets = collectNestedSignTargets;
afterSignHook.runAdHocSign = runAdHocSign;
afterSignHook.isMachOFile = isMachOFile;

module.exports = afterSignHook;
