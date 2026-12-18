#!/usr/bin/env node
/**
 * Step 3 Automated Patcher for unkwsr/open-aim macOS compatibility.
 *
 * Usage:
 *   node scripts/macos/apply-step3.mjs            # Apply Step 3 packaging & runtime patches idempotently
 *   node scripts/macos/apply-step3.mjs --dry-run  # Preview changes without writing
 *   node scripts/macos/apply-step3.mjs --rollback # Restore Step 3 backed-up files
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const args = new Set(process.argv.slice(2));
const DRY_RUN = args.has('--dry-run');
const ROLLBACK = args.has('--rollback');

const BACKUP_DIR = path.join(REPO_ROOT, '.macos-port-backups', 'step3');
const STEP3_MARKER = '/* [open-aim-macos-step3] */';

function log(msg) {
  console.log(`[macos-step3] ${msg}`);
}

function warn(msg) {
  console.warn(`[macos-step3][warn] ${msg}`);
}

function backupFileOnce(relPath) {
  const abs = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(abs)) return;
  const backupTarget = path.join(BACKUP_DIR, relPath);
  if (!fs.existsSync(backupTarget) && !DRY_RUN) {
    fs.mkdirSync(path.dirname(backupTarget), { recursive: true });
    fs.copyFileSync(abs, backupTarget);
    log(`Backed up ${relPath} -> .macos-port-backups/step3/${relPath}`);
  }
}

function rollbackAll() {
  if (!fs.existsSync(BACKUP_DIR)) {
    log('No Step 3 backups found to roll back.');
    return;
  }
  const walk = (dir, base = '') => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = path.join(base, entry.name);
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, rel);
      } else {
        const dest = path.join(REPO_ROOT, rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.copyFileSync(full, dest);
        log(`Restored ${rel}`);
      }
    }
  };
  walk(BACKUP_DIR);
  log('Step 3 rollback complete.');
}

function checkJsSyntax(absPath) {
  try {
    execFileSync(process.execPath, ['--check', absPath], { stdio: 'pipe' });
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: (err.stderr && err.stderr.toString()) || err.message
    };
  }
}

function writeJsAndVerify(relPath, original, updated) {
  const abs = path.join(REPO_ROOT, relPath);
  backupFileOnce(relPath);
  fs.writeFileSync(abs, updated, 'utf8');
  const check = checkJsSyntax(abs);
  if (!check.ok) {
    fs.writeFileSync(abs, original, 'utf8');
    throw new Error(`Syntax check failed after patching ${relPath}; restored previous version.\n${check.error}`);
  }
}

/**
 * Pure helper exported for unit testing: applies the platform resource split needed by the
 * packaged app. `platform/` must be in `files` (asarUnpack alone does not add files), Windows-only
 * binaries stay in `win.extraResources`, and macOS carries the full game site plus excludes
 * `content-list.json` so it never tries to download files into its signed bundle.
 */
export function normalizeMacPackaging(existingBuild = {}) {
  const build = JSON.parse(JSON.stringify(existingBuild || {}));

  // 1. Include platform/**/* in the archive.
  if (Array.isArray(build.files)) {
    const hasPlatform = build.files.some((p) => typeof p === 'string' && /^platform\/(\*\*\/\*|\*\*|\*)$/.test(p));
    if (!hasPlatform) build.files.push('platform/**/*');
  } else if (typeof build.files === 'string') {
    if (!/platform\//.test(build.files)) build.files = [build.files, 'platform/**/*'];
  }

  const win = (build.win && typeof build.win === 'object') ? build.win : null;
  const mac = (build.mac && typeof build.mac === 'object') ? build.mac : null;

  if (win && Array.isArray(build.extraResources)) {
    const isSite = (entry) => entry && entry.from === 'site' && entry.to === 'site';
    const isWinOnly = (entry) => entry && typeof entry.from === 'string'
      && (entry.from.includes('native-push') || entry.from.includes('vc-runtime'));
    const hasSiteExclusions = (entry) => isSite(entry) && Array.isArray(entry.filter)
      && entry.filter.some((p) => /^!\s*(aim-maps|aim-viewmodel)/.test(p));

    const moveToWin = build.extraResources.filter((entry) => isWinOnly(entry) || hasSiteExclusions(entry));
    if (moveToWin.length) {
      build.extraResources = build.extraResources.filter((entry) => !moveToWin.includes(entry));
      win.extraResources = Array.isArray(win.extraResources) ? win.extraResources : [];
      for (const entry of moveToWin) {
        if (!win.extraResources.some((existing) => JSON.stringify(existing) === JSON.stringify(entry))) {
          win.extraResources.push(entry);
        }
      }
    }

    if (mac && moveToWin.some(isSite)) {
      mac.extraResources = Array.isArray(mac.extraResources) ? mac.extraResources : [];
      const hasFullSite = mac.extraResources.some((entry) => isSite(entry)
        && Array.isArray(entry.filter) && entry.filter.includes('**/*') && !hasSiteExclusions(entry));
      if (!hasFullSite) {
        mac.extraResources.push({ from: 'site', to: 'site', filter: ['**/*', '!**/source.json'] });
      }
    }
  }

  // 2. macOS carries the site files directly, so never use the download-on-first-start list.
  if (mac) {
    mac.files = Array.isArray(mac.files) ? mac.files : [];
    if (!mac.files.includes('!content-list.json')) mac.files.push('!content-list.json');
  }

  return build;
}

/**
 * Pure helper exported for unit testing: merges macOS `electron-builder` fields
 * into an existing `build` config object without clobbering Windows/Linux fields.
 */
export function mergeElectronBuilderMacConfig(existingBuild = {}, options = {}) {
  const build = JSON.parse(JSON.stringify(existingBuild || {}));

  if (!build.appId) build.appId = 'com.openvaim.aimtrainer';
  if (!build.productName) build.productName = 'openVaim';

  // Ensure platform/** is unpacked from app.asar so main-world shims & scripts are directly readable
  const unpackSet = new Set(
    Array.isArray(build.asarUnpack)
      ? build.asarUnpack
      : (typeof build.asarUnpack === 'string' ? [build.asarUnpack] : [])
  );
  unpackSet.add('platform/**');
  build.asarUnpack = Array.from(unpackSet);

  // Only set our afterSign hook if upstream hasn't defined a custom one
  if (!build.afterSign) {
    build.afterSign = 'build/macos/after-sign.cjs';
  }

  // If upstream has neither extraResources nor extraFiles, and ../base exists, include ../base -> base
  const hasBaseMapping = [...(build.extraResources || []), ...(build.extraFiles || [])].some((item) => {
    const str = typeof item === 'string' ? item : JSON.stringify(item || {});
    return /base/i.test(str);
  });
  if (!hasBaseMapping && options.hasRepoBaseDir) {
    build.extraResources = Array.isArray(build.extraResources) ? build.extraResources : [];
    build.extraResources.push({
      from: '../base',
      to: 'base',
      filter: ['**/*', '!.DS_Store']
    });
  }

  const existingMac = (build.mac && typeof build.mac === 'object') ? build.mac : {};
  const existingExtendInfo = (existingMac.extendInfo && typeof existingMac.extendInfo === 'object')
    ? existingMac.extendInfo
    : {};

  build.mac = {
    category: 'public.app-category.games',
    icon: 'build/macos/icon.png',
    darkModeSupport: true,
    hardenedRuntime: true,
    gatekeeperAssess: false,
    entitlements: 'build/macos/entitlements.mac.plist',
    entitlementsInherit: 'build/macos/entitlements.mac.inherit.plist',
    artifactName: '${productName}-${version}-mac-${arch}.${ext}',
    ...existingMac,
    // No per-target arch arrays here: the build flags (--arm64, --x64, --universal, --all) choose the
    // architectures. Arch arrays on the targets made electron-builder build both arches for every flag.
    target: ['dmg', 'zip'],
    extendInfo: {
      NSHighResolutionCapable: true,
      NSSupportsAutomaticGraphicsSwitching: true,
      ...existingExtendInfo,
      NSAppTransportSecurity: {
        NSAllowsLocalNetworking: true,
        NSAllowsArbitraryLoadsInWebContent: true,
        ...(existingExtendInfo.NSAppTransportSecurity || {})
      }
    }
  };

  // Fix common upstream pitfall: if existingMac.icon pointed to a Windows `.ico` file, upgrade it to `build/macos/icon.png`
  if (typeof build.mac.icon === 'string' && /\.ico$/i.test(build.mac.icon)) {
    build.mac.icon = 'build/macos/icon.png';
  }

  const existingDmg = (build.dmg && typeof build.dmg === 'object') ? build.dmg : {};
  build.dmg = {
    sign: false,
    writeUpdateInfo: false,
    window: { width: 540, height: 380 },
    contents: [
      { x: 140, y: 180 },
      { x: 400, y: 180, type: 'link', path: '/Applications' }
    ],
    ...existingDmg
  };

  return build;
}

function patchAppPackageJson() {
  const rel = path.join('app', 'package.json');
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) {
    warn(`Skipped ${rel} (not found).`);
    return { status: 'missing', file: rel };
  }

  const rawOriginal = fs.readFileSync(abs, 'utf8');
  const pkg = JSON.parse(rawOriginal);

  pkg.scripts = pkg.scripts || {};
  const macScripts = {
    'build:mac': 'node scripts/build-mac.mjs',
    'build:mac:arm64': 'node scripts/build-mac.mjs --arm64',
    'build:mac:x64': 'node scripts/build-mac.mjs --x64',
    'build:mac:all': 'node scripts/build-mac.mjs --all',
    'build:mac:universal': 'node scripts/build-mac.mjs --universal',
    'build:mac:dir': 'node scripts/build-mac.mjs --dir',
    'verify:mac': 'node ../scripts/macos/verify-all-macos.mjs'
  };

  for (const [k, v] of Object.entries(macScripts)) {
    pkg.scripts[k] = v;
  }

  // Ensure electron-builder is declared if completely missing
  const hasEb = Boolean(
    (pkg.devDependencies && pkg.devDependencies['electron-builder']) ||
    (pkg.dependencies && pkg.dependencies['electron-builder'])
  );
  if (!hasEb) {
    pkg.devDependencies = pkg.devDependencies || {};
    pkg.devDependencies['electron-builder'] = '^25.1.8';
    log('Added electron-builder@^25.1.8 to app/package.json devDependencies (run `cd app && npm install` if not yet installed).');
  }

  // Check whether builder config lives in app/electron-builder.json or app/package.json#build
  const separateBuilderRel = path.join('app', 'electron-builder.json');
  const separateBuilderAbs = path.join(REPO_ROOT, separateBuilderRel);
  const hasRepoBaseDir = fs.existsSync(path.join(REPO_ROOT, 'base'));

  if (fs.existsSync(separateBuilderAbs) && !pkg.build) {
    const ebOriginal = fs.readFileSync(separateBuilderAbs, 'utf8');
    const ebParsed = JSON.parse(ebOriginal);
    const ebMerged = normalizeMacPackaging(mergeElectronBuilderMacConfig(ebParsed, { hasRepoBaseDir }));
    const ebFormatted = JSON.stringify(ebMerged, null, 2) + '\n';

    if (!DRY_RUN && ebFormatted !== ebOriginal) {
      backupFileOnce(separateBuilderRel);
      fs.writeFileSync(separateBuilderAbs, ebFormatted, 'utf8');
      log(`Patched ${separateBuilderRel} with macOS targets, entitlements & DMG config.`);
    }
  } else {
    pkg.build = normalizeMacPackaging(mergeElectronBuilderMacConfig(pkg.build || {}, { hasRepoBaseDir }));
  }

  const formatted = JSON.stringify(pkg, null, 2) + '\n';
  if (formatted === rawOriginal) {
    log(`${rel} already up to date for Step 3.`);
    return { status: 'already-patched', file: rel };
  }

  if (DRY_RUN) {
    log(`[dry-run] Would patch ${rel} with build:mac* scripts and electron-builder mac/dmg config.`);
    return { status: 'dry-run', file: rel };
  }

  backupFileOnce(rel);
  fs.writeFileSync(abs, formatted, 'utf8');
  JSON.parse(fs.readFileSync(abs, 'utf8')); // Validate serialized JSON
  log(`Patched and JSON-verified ${rel}.`);
  return { status: 'patched', file: rel };
}

function patchPlatformIndexCjs() {
  const rel = path.join('app', 'platform', 'index.cjs');
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) {
    warn(`${rel} not found (Step 1 not detected; main.js hook will still run packaged runtime normalizer).`);
    return { status: 'missing-step1-index', file: rel };
  }

  const original = fs.readFileSync(abs, 'utf8');
  if (original.includes(STEP3_MARKER)) {
    log(`${rel} already integrates Step 3 packaged runtime.`);
    return { status: 'already-patched', file: rel };
  }

  let updated = `${STEP3_MARKER}\nconst macPackaged = require('./macos-packaged-runtime.cjs');\n` + original;

  if (updated.includes('macPaths.ensureEnvFallbacks(app);')) {
    updated = updated.replace(
      'macPaths.ensureEnvFallbacks(app);',
      `macPaths.ensureEnvFallbacks(app);\n  macPackaged.initMacOSPackagedRuntime(electron, options);`
    );
  }

  if (updated.includes('module.exports = {')) {
    updated = updated.replace(
      'module.exports = {',
      'module.exports = {\n  ...macPackaged,'
    );
  }

  if (DRY_RUN) {
    log(`[dry-run] Would wire Step 3 packaged runtime into ${rel}.`);
    return { status: 'dry-run', file: rel };
  }

  writeJsAndVerify(rel, original, updated);
  log(`Wired Step 3 packaged runtime into ${rel}.`);
  return { status: 'patched', file: rel };
}

function patchMainJs() {
  const rel = path.join('app', 'main.js');
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) {
    warn(`Skipped ${rel} (not found).`);
    return { status: 'missing', file: rel };
  }

  const original = fs.readFileSync(abs, 'utf8');
  if (original.includes(STEP3_MARKER)) {
    log(`${rel} already patched for Step 3.`);
    return { status: 'already-patched', file: rel };
  }

  // If Step 1's initMacOSCoreRuntime() is already in main.js AND platform/index.cjs exists,
  // add a compact Step 3 marker + packaged runtime guard right after Step 1/Step 2 bootstrap.
  const isEsm = /^\s*import\s+.+\s+from\s+['"]/m.test(original);
  const callLine = isEsm
    ? `${STEP3_MARKER}\nimport { createRequire as __createMacStep3Req } from 'node:module';\n__createMacStep3Req(import.meta.url)('./platform/macos-packaged-runtime.cjs').initMacOSPackagedRuntime();\n`
    : `${STEP3_MARKER}\nrequire('./platform/macos-packaged-runtime.cjs').initMacOSPackagedRuntime();\n`;

  let updated = original;
  if (original.includes('initMacOSInputAndDisplay();')) {
    updated = updated.replace(
      'initMacOSInputAndDisplay();',
      `initMacOSInputAndDisplay();\n${isEsm ? "__createMacRequire(import.meta.url)('./platform/macos-packaged-runtime.cjs').initMacOSPackagedRuntime();" : "require('./platform/macos-packaged-runtime.cjs').initMacOSPackagedRuntime();"}\n${STEP3_MARKER}`
    );
  } else if (original.includes('__macCore.initMacOSCoreRuntime();')) {
    updated = updated.replace(
      '__macCore.initMacOSCoreRuntime();',
      `__macCore.initMacOSCoreRuntime();\n${isEsm ? "__createMacRequire(import.meta.url)('./platform/macos-packaged-runtime.cjs').initMacOSPackagedRuntime();" : "require('./platform/macos-packaged-runtime.cjs').initMacOSPackagedRuntime();"}\n${STEP3_MARKER}`
    );
  } else if (/^\s*['"]use strict['"];?\s*\n/.test(updated)) {
    updated = updated.replace(/^(\s*['"]use strict['"];?\s*\n)/, `$1${callLine}`);
  } else {
    updated = `${callLine}${updated}`;
  }

  if (DRY_RUN) {
    log(`[dry-run] Would patch ${rel} with Step 3 packaged Finder cwd/PATH normalizer.`);
    return { status: 'dry-run', file: rel };
  }

  writeJsAndVerify(rel, original, updated);
  log(`Patched and syntax-verified ${rel}.`);
  return { status: 'patched', file: rel };
}

function ensureExecutablePermissions() {
  if (DRY_RUN || process.platform === 'win32') return;
  const execFiles = [
    'app/scripts/build-mac.mjs',
    'scripts/macos/generate-mac-icon.mjs',
    'scripts/macos/install-or-unquarantine-mac.command',
    'scripts/macos/apply-step3.mjs',
    'scripts/macos/verify-step3.mjs',
    'scripts/macos/verify-all-macos.mjs',
    'apply-step3.sh'
  ];
  for (const rel of execFiles) {
    const abs = path.join(REPO_ROOT, rel);
    if (fs.existsSync(abs)) {
      try { fs.chmodSync(abs, 0o755); } catch (_) {}
    }
  }
}

function main() {
  if (ROLLBACK) {
    rollbackAll();
    return;
  }

  const requiredFiles = [
    'app/build/macos/entitlements.mac.plist',
    'app/build/macos/entitlements.mac.inherit.plist',
    'app/build/macos/after-sign.cjs',
    'app/build/macos/icon.png',
    'app/platform/macos-packaged-runtime.cjs',
    'app/scripts/build-mac.mjs',
    'scripts/macos/generate-mac-icon.mjs',
    'scripts/macos/install-or-unquarantine-mac.command',
    '.github/workflows/build-macos.yml'
  ];

  for (const rel of requiredFiles) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing ${rel}. Extract the Step 3 zip at the root of the open-aim repository first.`);
    }
  }

  log(`Target repository root: ${REPO_ROOT}${DRY_RUN ? ' (DRY RUN)' : ''}`);

  const results = [
    patchPlatformIndexCjs(),
    patchMainJs(),
    patchAppPackageJson()
  ];

  ensureExecutablePermissions();

  log('Step 3 summary:');
  for (const r of results) {
    log(`  - ${r.file}: ${r.status}`);
  }
  log('Run `node scripts/macos/verify-all-macos.mjs` to validate the full 3-step macOS port.');
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main();
}
