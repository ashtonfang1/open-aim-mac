#!/usr/bin/env node
/**
 * Step 1 Automated Patcher for unkwsr/open-aim macOS compatibility.
 *
 * Usage:
 *   node scripts/macos/apply-step1.mjs            # Apply Step 1 patches idempotently
 *   node scripts/macos/apply-step1.mjs --dry-run  # Preview changes without writing
 *   node scripts/macos/apply-step1.mjs --rollback # Restore backed-up files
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

const BACKUP_DIR = path.join(REPO_ROOT, '.macos-port-backups', 'step1');
const MARKER = '/* [open-aim-macos-step1] */';

function log(msg) {
  console.log(`[macos-step1] ${msg}`);
}

function warn(msg) {
  console.warn(`[macos-step1][warn] ${msg}`);
}

function backupFileOnce(relPath) {
  const abs = path.join(REPO_ROOT, relPath);
  if (!fs.existsSync(abs)) return;
  const backupTarget = path.join(BACKUP_DIR, relPath);
  if (!fs.existsSync(backupTarget) && !DRY_RUN) {
    fs.mkdirSync(path.dirname(backupTarget), { recursive: true });
    fs.copyFileSync(abs, backupTarget);
    log(`Backed up original ${relPath} -> .macos-port-backups/step1/${relPath}`);
  }
}

function rollbackAll() {
  if (!fs.existsSync(BACKUP_DIR)) {
    log('No Step 1 backups found to roll back.');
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
  log('Rollback complete.');
}

function isAppEsm() {
  const pkgPath = path.join(REPO_ROOT, 'app', 'package.json');
  if (!fs.existsSync(pkgPath)) return false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg.type === 'module';
  } catch (_) {
    return false;
  }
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

function patchMainJs() {
  const rel = path.join('app', 'main.js');
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) {
    warn(`Skipped ${rel} (not found in ${REPO_ROOT}).`);
    return { status: 'missing', file: rel };
  }

  const original = fs.readFileSync(abs, 'utf8');
  if (original.includes(MARKER)) {
    log(`${rel} already patched with Step 1 bootstrap.`);
    return { status: 'already-patched', file: rel };
  }

  const esm = isAppEsm() || /^\s*import\s+.+\s+from\s+['"]/m.test(original);
  const bootstrapSnippet = esm
    ? `${MARKER}\nimport { createRequire as __createMacRequire } from 'node:module';\nconst __macCore = __createMacRequire(import.meta.url)('./platform/index.cjs');\n__macCore.initMacOSCoreRuntime();\n`
    : `${MARKER}\nconst __macCore = require('./platform/index.cjs');\n__macCore.initMacOSCoreRuntime();\n`;

  let updated = original;

  // Insert right after 'use strict' or shebang if present, otherwise at top of file.
  if (/^#!.*\n/.test(updated)) {
    updated = updated.replace(/^(#!.*\n)/, `$1${bootstrapSnippet}`);
  } else if (/^\s*['"]use strict['"];?\s*\n/.test(updated)) {
    updated = updated.replace(/^(\s*['"]use strict['"];?\s*\n)/, `$1${bootstrapSnippet}`);
  } else {
    updated = `${bootstrapSnippet}${updated}`;
  }

  // Also replace any hardcoded backslash `%APPDATA%\\AimTrainer-Backups` literals if present.
  updated = updated.replace(
    /process\.env\.APPDATA\s*\+\s*['"]\\\\AimTrainer-Backups['"]/g,
    `__macCore.getBackupsDir()`
  );
  updated = updated.replace(
    /`\$\{process\.env\.APPDATA\}\\\\AimTrainer-Backups`/g,
    `__macCore.getBackupsDir()`
  );

  if (DRY_RUN) {
    log(`[dry-run] Would patch ${rel} (${esm ? 'ESM' : 'CommonJS'} bootstrap).`);
    return { status: 'dry-run', file: rel };
  }

  backupFileOnce(rel);
  fs.writeFileSync(abs, updated, 'utf8');

  const check = checkJsSyntax(abs);
  if (!check.ok) {
    // Restore automatically if syntax check fails.
    fs.writeFileSync(abs, original, 'utf8');
    throw new Error(`Syntax check failed after patching ${rel}; restored original.\n${check.error}`);
  }

  log(`Patched and syntax-verified ${rel}.`);
  return { status: 'patched', file: rel };
}


function wrapBalancedCalls(source, targetCall, wrapperFn) {
  let out = '';
  let idx = 0;
  const needle = `${targetCall}(`;
  while (idx < source.length) {
    const hit = source.indexOf(needle, idx);
    if (hit === -1) {
      out += source.slice(idx);
      break;
    }
    // Check word boundary before targetCall
    if (hit > 0 && /[A-Za-z0-9_$]/.test(source[hit - 1])) {
      out += source.slice(idx, hit + needle.length);
      idx = hit + needle.length;
      continue;
    }
    out += source.slice(idx, hit);
    let depth = 0;
    let cursor = hit + targetCall.length; // points at '('
    let quote = null;
    while (cursor < source.length) {
      const ch = source[cursor];
      if (quote) {
        if (ch === '\\') {
          cursor += 2;
          continue;
        }
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === '`') {
        quote = ch;
      } else if (ch === '(') {
        depth++;
      } else if (ch === ')') {
        depth--;
        if (depth === 0) {
          cursor++;
          break;
        }
      }
      cursor++;
    }
    const callExpr = source.slice(hit, cursor);
    out += `${wrapperFn}(${callExpr})`;
    idx = cursor;
  }
  return out;
}

function patchBackupsJs() {
  const rel = path.join('app', 'backups.js');
  const abs = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(abs)) {
    warn(`Skipped ${rel} (not found).`);
    return { status: 'missing', file: rel };
  }

  const original = fs.readFileSync(abs, 'utf8');
  if (original.includes(MARKER)) {
    log(`${rel} already patched with Step 1 backup & .DS_Store guards.`);
    return { status: 'already-patched', file: rel };
  }

  const esm = isAppEsm() || /^\s*import\s+.+\s+from\s+['"]/m.test(original);
  const header = esm
    ? `${MARKER}\nimport { createRequire as __createMacBackupReq } from 'node:module';\nconst __macPaths = __createMacBackupReq(import.meta.url)('./platform/macos-paths.cjs');\n__macPaths.ensureEnvFallbacks();\n`
    : `${MARKER}\nconst __macPaths = require('./platform/macos-paths.cjs');\n__macPaths.ensureEnvFallbacks();\n`;

  let updated = original;
  if (/^\s*['"]use strict['"];?\s*\n/.test(updated)) {
    updated = updated.replace(/^(\s*['"]use strict['"];?\s*\n)/, `$1${header}`);
  } else {
    updated = `${header}${updated}`;
  }

  // Upgrade hardcoded Windows backslash joins with process.env.APPDATA to __macPaths.getBackupsDir()
  updated = updated.replace(
    /process\.env\.APPDATA\s*\+\s*['"]\\\\AimTrainer-Backups['"]/g,
    `__macPaths.getBackupsDir()`
  );
  updated = updated.replace(
    /`\$\{process\.env\.APPDATA\}\\\\AimTrainer-Backups`/g,
    `__macPaths.getBackupsDir()`
  );

  // Wrap fs.readdirSync(...) calls inside backups.js using balanced-parenthesis scanning
  // so nested expressions like fs.readdirSync(path.join(a, b), { withFileTypes: true }) stay valid.
  updated = wrapBalancedCalls(updated, 'fs.readdirSync', '__macPaths.filterValidDirectoryEntries');

  if (DRY_RUN) {
    log(`[dry-run] Would patch ${rel} (Darwin paths + .DS_Store backup filter).`);
    return { status: 'dry-run', file: rel };
  }

  backupFileOnce(rel);
  fs.writeFileSync(abs, updated, 'utf8');

  const check = checkJsSyntax(abs);
  if (!check.ok) {
    fs.writeFileSync(abs, original, 'utf8');
    throw new Error(`Syntax check failed after patching ${rel}; restored original.\n${check.error}`);
  }

  log(`Patched and syntax-verified ${rel}.`);
  return { status: 'patched', file: rel };
}

function patchPreloadAndPlayerTools() {
  const relPreload = path.join('app', 'preload.js');
  const absPreload = path.join(REPO_ROOT, relPreload);
  if (!fs.existsSync(absPreload)) {
    return { status: 'missing', file: relPreload };
  }

  const original = fs.readFileSync(absPreload, 'utf8');
  if (original.includes(MARKER)) {
    log(`${relPreload} already patched.`);
    return { status: 'already-patched', file: relPreload };
  }

  // Only expose an extra bridge method if contextBridge & ipcRenderer are present in preload.js.
  if (!original.includes('contextBridge') || !original.includes('ipcRenderer')) {
    log(`${relPreload} does not use standard contextBridge/ipcRenderer pattern; leaving untouched.`);
    return { status: 'skipped', file: relPreload };
  }

  const snippet = `\n${MARKER}\ntry {\n  const { contextBridge: __cb, ipcRenderer: __ipc } = require('electron');\n  if (__cb && __ipc && process.platform === 'darwin') {\n    __cb.exposeInMainWorld('openVaimMac', {\n      platform: 'darwin',\n      arch: process.arch,\n      pickValorantIni: () => __ipc.invoke('openvaim:macos-pick-valorant-ini')\n    });\n  }\n} catch (_) {}\n`;

  const updated = `${original.trimEnd()}\n${snippet}`;

  if (DRY_RUN) {
    log(`[dry-run] Would append openVaimMac bridge to ${relPreload}.`);
    return { status: 'dry-run', file: relPreload };
  }

  backupFileOnce(relPreload);
  fs.writeFileSync(absPreload, updated, 'utf8');

  const check = checkJsSyntax(absPreload);
  if (!check.ok) {
    fs.writeFileSync(absPreload, original, 'utf8');
    throw new Error(`Syntax check failed after patching ${relPreload}; restored original.\n${check.error}`);
  }

  log(`Patched and syntax-verified ${relPreload}.`);
  return { status: 'patched', file: relPreload };
}

function scanRemainingWindowsisms() {
  const appDir = path.join(REPO_ROOT, 'app');
  if (!fs.existsSync(appDir)) return [];

  const findings = [];
  for (const entry of fs.readdirSync(appDir, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.(c?js|mjs)$/.test(entry.name)) continue;
    const full = path.join(appDir, entry.name);
    const text = fs.readFileSync(full, 'utf8');
    if (/openVaim-Setup\.exe/i.test(text)) {
      findings.push({ file: `app/${entry.name}`, note: 'References openVaim-Setup.exe (guarded at runtime by macos-updater-guard.cjs)' });
    }
    if (/LOCALAPPDATA/.test(text)) {
      findings.push({ file: `app/${entry.name}`, note: 'References LOCALAPPDATA (polyfilled & bridged by macos-paths.cjs + macos-valorant-import.cjs)' });
    }
  }
  return findings;
}

function main() {
  if (ROLLBACK) {
    rollbackAll();
    return;
  }

  const requiredPlatformFiles = [
    'app/platform/index.cjs',
    'app/platform/macos-paths.cjs',
    'app/platform/macos-lifecycle.cjs',
    'app/platform/macos-valorant-import.cjs',
    'app/platform/macos-updater-guard.cjs'
  ];

  for (const rel of requiredPlatformFiles) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) {
      throw new Error(`Missing ${rel}. Extract the Step 1 zip at the root of the open-aim repository first.`);
    }
  }

  log(`Target repository root: ${REPO_ROOT}${DRY_RUN ? ' (DRY RUN)' : ''}`);

  const results = [
    patchMainJs(),
    patchBackupsJs(),
    patchPreloadAndPlayerTools()
  ];

  const findings = scanRemainingWindowsisms();
  for (const f of findings) {
    log(`Audit note [${f.file}]: ${f.note}`);
  }

  log('Step 1 summary:');
  for (const r of results) {
    log(`  - ${r.file}: ${r.status}`);
  }
  log('Run `node scripts/macos/verify-step1.mjs` next to validate Step 1.');
}

main();
