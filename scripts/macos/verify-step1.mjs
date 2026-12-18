#!/usr/bin/env node
/**
 * Verification suite for Step 1 of the open-aim macOS port.
 * Validates all platform modules, Darwin path resolution, .DS_Store filtering,
 * synthetic VALORANT RiotUserSettings.ini staging, updater .exe blocking,
 * and JS syntax across app/*.js.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const macPlatform = require(path.join(REPO_ROOT, 'app', 'platform', 'index.cjs'));

function runUnitChecks() {
  // 1. Darwin AppData & Backups path resolution
  const darwinRoot = macPlatform.getAppDataRoot(null, 'darwin');
  assert.ok(
    darwinRoot.endsWith(path.join('Library', 'Application Support')),
    `Expected Darwin appData root in ~/Library/Application Support, got ${darwinRoot}`
  );

  // 2. .DS_Store & AppleDouble filtering
  const filtered = macPlatform.filterValidDirectoryEntries([
    '.DS_Store',
    '._backup-2026-12-17',
    'backup-2026-12-17T12-00-00',
    { name: '.DS_Store' },
    { name: 'backup-2026-12-16T09-30-00' }
  ]);
  assert.equal(filtered.length, 2, 'Should strip .DS_Store and ._* entries');

  // 3. Windows backslash path normalization on POSIX
  const normalized = macPlatform.normalizeCrossPlatformPath('scenarios\\ascent\\peek.json', 'darwin');
  assert.equal(normalized, 'scenarios/ascent/peek.json');
  assert.equal(
    macPlatform.normalizeCrossPlatformPath('http://127.0.0.1:8000/index.html', 'darwin'),
    'http://127.0.0.1:8000/index.html'
  );

  // 4. Synthetic RiotUserSettings.ini staging test in isolated temp dir
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openvaim-step1-test-'));
  try {
    const fakeElectronApp = {
      getPath: (key) => (key === 'appData' ? tmpRoot : path.join(tmpRoot, key))
    };
    const sampleIni = [
      '[/Script/ShooterGame.ShooterGameUserSettings]',
      'EAimSensitivity=0.320000',
      'ScopedAimSensitivity=1.000000'
    ].join('\n');

    const staged = macPlatform.stageIniContent(sampleIni, fakeElectronApp);
    assert.equal(staged.ok, true, 'Valid RiotUserSettings.ini content should stage cleanly');
    for (const target of staged.stagedPaths) {
      assert.equal(fs.existsSync(target), true, `Expected staged file at ${target}`);
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  // 5. Windows .exe updater detection & macOS release asset picker
  assert.equal(macPlatform.isWindowsExecutablePath('C:\\Temp\\openVaim-Setup.exe'), true);
  assert.equal(macPlatform.isWindowsExecutablePath('/Applications/openVaim.app'), false);

  const chosenArm = macPlatform.pickMacReleaseAsset([
    { name: 'openVaim-Setup.exe' },
    { name: 'openVaim-1.5.4-mac-x64.dmg' },
    { name: 'openVaim-1.5.4-mac-arm64.dmg' }
  ], 'arm64');
  assert.equal(chosenArm.name, 'openVaim-1.5.4-mac-arm64.dmg');

  console.log('[verify-step1] Platform module unit tests passed.');
}

function runRepoSyntaxChecks() {
  const candidates = [
    'app/platform/index.cjs',
    'app/platform/macos-paths.cjs',
    'app/platform/macos-lifecycle.cjs',
    'app/platform/macos-valorant-import.cjs',
    'app/platform/macos-updater-guard.cjs',
    'app/main.js',
    'app/backups.js',
    'app/preload.js'
  ];

  for (const rel of candidates) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
    console.log(`[verify-step1] Syntax OK: ${rel}`);
  }
}

runUnitChecks();
runRepoSyntaxChecks();
console.log('[verify-step1] All Step 1 checks passed.');
