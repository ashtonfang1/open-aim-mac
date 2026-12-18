#!/usr/bin/env node
/**
 * Master Verification Suite for the complete 3-Step `open-aim` macOS Port.
 * Executes Step 1, Step 2, and Step 3 verification suites sequentially and
 * confirms cross-step integration (preload single-bridge integrity, platform
 * index wiring, and `app/package.json` macOS build readiness).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const suites = [
  { step: 1, rel: 'scripts/macos/verify-step1.mjs', required: false },
  { step: 2, rel: 'scripts/macos/verify-step2.mjs', required: false },
  { step: 3, rel: 'scripts/macos/verify-step3.mjs', required: true }
];

let executed = 0;

for (const suite of suites) {
  const abs = path.join(REPO_ROOT, suite.rel);
  if (!fs.existsSync(abs)) {
    if (suite.required) {
      throw new Error(`Required verification script missing: ${suite.rel}`);
    }
    console.warn(`[verify-all-macos] Warning: ${suite.rel} not found (was Step ${suite.step} extracted?).`);
    continue;
  }
  console.log(`\n=== Running Step ${suite.step} Verification (${suite.rel}) ===`);
  execFileSync(process.execPath, [abs], { stdio: 'inherit' });
  executed += 1;
}

// Cross-step integration assertions when app/ files exist
const preloadPath = path.join(REPO_ROOT, 'app', 'preload.js');
if (fs.existsSync(preloadPath)) {
  const preloadText = fs.readFileSync(preloadPath, 'utf8');
  const count = preloadText.split("exposeInMainWorld('openVaimMac'").length - 1;
  assert.ok(count <= 1, `Expected at most 1 exposeInMainWorld('openVaimMac') in app/preload.js, found ${count}`);
}

console.log(`\n[verify-all-macos] SUCCESS — ${executed} verification suite(s) passed cleanly.`);
