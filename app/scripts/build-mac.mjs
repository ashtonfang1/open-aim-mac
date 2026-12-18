#!/usr/bin/env node
/**
 * Step 3 (open-aim macOS port): Smart macOS Build Orchestrator for `openVaim`.
 *
 * Invoked via `cd app && npm run build:mac` (or `:arm64`, `:x64`, `:all`, `:universal`, `:dir`).
 *
 * Responsibilities:
 *  1. Runs any upstream scenario/training-set prebuild script discovered in `app/package.json`
 *     or `../scripts/` so `app/training-set.json` is up to date before bundling.
 *  2. Checks required game asset folders (`../base` and `app/site`) per `docs/game-files.md`
 *     (supports `--ci-smoke` / `--allow-missing-game-files` for clean CI packaging tests).
 *  3. Generates/verifies `app/build/macos/icon.icns` (on macOS) and `1024x1024` `icon.png`.
 *  4. Uses ad-hoc signing (`mac.identity: "-"`) automatically when no Apple Developer
 *     certificate (`CSC_LINK` / `CSC_NAME`) is set, avoiding Keychain hangs/failures and
 *     giving Apple Silicon a valid signature.
 *  5. Invokes `electron-builder --mac` for the requested targets/architectures.
 *  6. Writes `.sha256` checksum files alongside `.dmg` / `.zip` outputs in `app/dist/`
 *     and copies `install-or-unquarantine-mac.command` for end users.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const APP_DIR = path.resolve(__dirname, '..');
const REPO_ROOT = path.resolve(APP_DIR, '..');

const rawArgs = process.argv.slice(2);
const argSet = new Set(rawArgs);

const DRY_RUN = argSet.has('--dry-run');
const DIR_ONLY = argSet.has('--dir');
const CI_SMOKE = argSet.has('--ci-smoke') || argSet.has('--allow-missing-game-files') || process.env.OPENVAIM_CI_SMOKE === '1';

function log(msg) {
  console.log(`[build-mac] ${msg}`);
}

function warn(msg) {
  console.warn(`[build-mac][warn] ${msg}`);
}

function resolveRequestedArchArgs() {
  const archFlags = [];
  if (argSet.has('--arm64')) archFlags.push('--arm64');
  if (argSet.has('--x64')) archFlags.push('--x64');
  if (argSet.has('--universal')) archFlags.push('--universal');

  if (archFlags.length > 0) return archFlags;

  if (argSet.has('--all') || process.env.OPENVAIM_MAC_ARCHS === 'all') {
    return ['--arm64', '--x64'];
  }

  // Default on macOS local dev: build native host architecture (fast!), or both in CI.
  if (process.env.CI === 'true' && process.env.OPENVAIM_MAC_HOST_ONLY !== '1') {
    return ['--arm64', '--x64'];
  }
  return [process.arch === 'x64' ? '--x64' : '--arm64'];
}

function runNodeStep(label, scriptPath) {
  log(`Running ${label}...`);
  if (DRY_RUN) return;
  const res = spawnSync(process.execPath, [scriptPath], { cwd: APP_DIR, stdio: 'inherit' });
  if (res.status !== 0) {
    throw new Error(`${label} exited with code ${res.status}`);
  }
}

function maybeRunUpstreamPrebuild() {
  const pkgPath = path.join(APP_DIR, 'package.json');
  if (!fs.existsSync(pkgPath)) return;
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const scripts = pkg.scripts || {};

  // 1. The lobby needs app/training-set.json (generated from scenarios/). Always build it.
  const scenarioScript = path.resolve(APP_DIR, '..', 'scripts', 'build-scenarios.mjs');
  let builtScenarios = false;
  if (fs.existsSync(scenarioScript)) {
    runNodeStep('scenario build (scripts/build-scenarios.mjs)', scenarioScript);
    builtScenarios = true;
  }

  // 2. Forks with a custom scenario builder (e.g. an npm script) keep working.
  if (!builtScenarios) {
    for (const name of ['build:scenarios', 'scenarios', 'prebuild:scenarios']) {
      if (!scripts[name]) continue;
      log(`Running upstream npm script "${name}"...`);
      if (!DRY_RUN) {
        const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
        const res = spawnSync(npm, ['run', name], { cwd: APP_DIR, stdio: 'inherit', shell: process.platform === 'win32' });
        if (res.status !== 0) throw new Error(`Upstream script "${name}" exited with code ${res.status}`);
      }
      break;
    }
  }

  // macOS bundles app/site completely (see build.mac.extraResources and the content-list.json exclusion),
  // so the Windows-only prebuild steps (game-file content list, Visual C++ runtime) are not run here.
}

function checkGameFiles() {
  const baseDir = path.join(REPO_ROOT, 'base');
  const siteDir = path.join(APP_DIR, 'site');

  const hasNonEmptyDir = (dir) => {
    try {
      return fs.existsSync(dir) && fs.readdirSync(dir).some((n) => !n.startsWith('.'));
    } catch (_) {
      return false;
    }
  };

  const baseOk = hasNonEmptyDir(baseDir);
  const siteOk = hasNonEmptyDir(siteDir);

  if (baseOk && siteOk) {
    log('Verified game asset directories (`base/` and `app/site/`).');
    return { createdStubs: [] };
  }

  const createdStubs = [];
  if (CI_SMOKE) {
    warn('`base/` or `app/site/` missing; creating temporary CI smoke-build placeholders (--ci-smoke).');
    if (!fs.existsSync(baseDir)) {
      fs.mkdirSync(baseDir, { recursive: true });
      const marker = path.join(baseDir, '.ci-smoke-placeholder');
      fs.writeFileSync(marker, 'placeholder\n');
      createdStubs.push(marker);
    }
    if (!fs.existsSync(siteDir)) {
      fs.mkdirSync(siteDir, { recursive: true });
      const marker = path.join(siteDir, 'index.html');
      fs.writeFileSync(marker, '<!doctype html><title>openVaim CI Smoke</title>\n');
      createdStubs.push(marker);
    }
    return { createdStubs };
  }

  warn(
    `Missing or empty ${!baseOk ? '`base/` ' : ''}${!siteOk ? '`app/site/`' : ''}. ` +
    'Check `docs/game-files.md` so the packaged app includes map/game assets (pass --ci-smoke to package without assets).'
  );
  return { createdStubs };
}

async function prepareIcons() {
  const iconGenUrl = new URL('../../scripts/macos/generate-mac-icon.mjs', import.meta.url);
  const mod = await import(iconGenUrl.href);
  return mod.ensureMacIcons({ repoRoot: REPO_ROOT });
}

function resolveElectronBuilderBin() {
  const localBin = path.join(
    APP_DIR,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
  );
  if (fs.existsSync(localBin)) {
    return { cmd: localBin, prefixArgs: [] };
  }
  return {
    cmd: process.platform === 'win32' ? 'npx.cmd' : 'npx',
    prefixArgs: ['electron-builder']
  };
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function writeDistArtifactsAndChecksums() {
  const distDir = path.join(APP_DIR, 'dist');
  if (!fs.existsSync(distDir)) return;

  const helperSrc = path.join(REPO_ROOT, 'scripts', 'macos', 'install-or-unquarantine-mac.command');
  if (fs.existsSync(helperSrc)) {
    const helperDest = path.join(distDir, 'install-or-unquarantine-mac.command');
    fs.copyFileSync(helperSrc, helperDest);
    try { fs.chmodSync(helperDest, 0o755); } catch (_) {}
  }

  for (const name of fs.readdirSync(distDir)) {
    if (!/\.(dmg|zip)$/i.test(name)) continue;
    const full = path.join(distDir, name);
    if (!fs.statSync(full).isFile()) continue;

    const digest = await sha256File(full);
    fs.writeFileSync(`${full}.sha256`, `${digest}  ${name}\n`, 'utf8');
    log(`SHA-256 ${name}: ${digest}`);
  }
}

async function main() {
  const archFlags = resolveRequestedArchArgs();
  maybeRunUpstreamPrebuild();
  const { createdStubs } = checkGameFiles();

  try {
    const iconInfo = await prepareIcons();
    const { cmd, prefixArgs } = resolveElectronBuilderBin();

    const builderArgs = [...prefixArgs, '--mac'];
    if (DIR_ONLY) {
      builderArgs.push('dir');
    }
    builderArgs.push(...archFlags);

    // Prefer generated multi-resolution `.icns` when present on macOS
    if (iconInfo.icnsPath && fs.existsSync(iconInfo.icnsPath)) {
      builderArgs.push(`-c.mac.icon=${path.relative(APP_DIR, iconInfo.icnsPath)}`);
    }

    // Fork CI builds check their own repository's releases (same override as the Windows installer workflow).
    const releaseRepository = process.env.OPENVAIM_RELEASE_REPOSITORY || process.env.GITHUB_REPOSITORY;
    if (releaseRepository && /^[a-z0-9][a-z0-9-]{0,38}\/(?!\.\.?$)[a-z0-9_.-]+$/i.test(releaseRepository)) {
      builderArgs.push(`--config.extraMetadata.openVaimReleaseRepository=${releaseRepository}`);
    }

    // Never auto-publish on local/PR builds unless `--publish` was explicitly passed
    if (!rawArgs.some((a) => a === '-p' || a.startsWith('--publish'))) {
      builderArgs.push('--publish', 'never');
    }

    const env = { ...process.env };
    // Empty env vars (GitHub Actions exports an empty string for unset secrets) must be removed:
    // electron-builder treats CSC_LINK="" as a configured certificate and fails with "app not a file".
    for (const key of ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_NAME', 'CSC_IDENTITY_AUTO_DISCOVERY', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID', 'APPLE_API_KEY', 'APPLE_API_KEY_ID', 'APPLE_API_ISSUER']) {
      if (env[key] !== undefined && String(env[key]).trim() === '') delete env[key];
    }
    if (!env.CSC_LINK && !env.CSC_NAME) {
      if (env.CSC_IDENTITY_AUTO_DISCOVERY === undefined) env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';
      // electron-builder skips the `afterSign` hook when no signing happened, so unsigned builds must be signed
      // ad-hoc by electron-builder itself (`mac.identity: "-"`). That signs every nested binary inside-out
      // with the V8 entitlements, which Apple Silicon needs before the app can open.
      if (!rawArgs.some((a) => a.startsWith('-c.mac.identity=') || a.startsWith('--config.mac.identity='))) {
        builderArgs.push('-c.mac.identity=-');
        log('No CSC_LINK/CSC_NAME detected -> using ad-hoc signing (mac.identity="-") with entitlements.');
      }
    }

    log(`Executing: ${cmd} ${builderArgs.join(' ')}`);
    if (DRY_RUN) {
      log('[dry-run] Skipping electron-builder execution.');
      return;
    }

    const res = spawnSync(cmd, builderArgs, {
      cwd: APP_DIR,
      env,
      stdio: 'inherit',
      shell: process.platform === 'win32'
    });

    if (res.status !== 0) {
      process.exit(res.status || 1);
    }

    await writeDistArtifactsAndChecksums();
    log('macOS build finished! Check `app/dist/` for .dmg / .zip / .app outputs.');
  } finally {
    for (const stub of createdStubs) {
      try { fs.rmSync(stub, { force: true }); } catch (_) {}
    }
  }
}

main().catch((err) => {
  console.error('[build-mac] Fatal error:', err && err.stack ? err.stack : err);
  process.exit(1);
});
