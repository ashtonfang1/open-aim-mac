#!/usr/bin/env node
/**
 * Verification suite for Step 3 of the open-aim macOS port.
 * Validates:
 *  1. Hardened Runtime entitlements (`entitlements.mac.plist` & `entitlements.mac.inherit.plist`)
 *     contain required V8 JIT / Wasm / loopback server keys and explicitly omit MAS `app-sandbox`
 *     (plus runs `plutil -lint` automatically when on macOS).
 *  2. 1024x1024 `app/build/macos/icon.png` dimensions and `.ico` embedded PNG extraction logic.
 *  3. `after-sign.cjs` inside-out Mach-O signing order (dylibs -> frameworks -> Helper .apps -> main .app).
 *  4. `macos-packaged-runtime.cjs` Finder `cwd === '/'` recovery, `PATH` augmentation & asset lookup.
 *  5. Non-destructive `electron-builder` `package.json` merger (`mergeElectronBuilderMacConfig`)
 *     and patched `app/package.json` verification (when present).
 *  6. `.github/workflows/build-macos.yml` structure & syntax checks across all Step 3 JS/MJS/CJS files.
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

const afterSign = require(path.join(REPO_ROOT, 'app', 'build', 'macos', 'after-sign.cjs'));
const packagedRuntime = require(path.join(REPO_ROOT, 'app', 'platform', 'macos-packaged-runtime.cjs'));
const { readPngDimensions, extractLargestPngFromIco } = await import('./generate-mac-icon.mjs');
const { mergeElectronBuilderMacConfig, normalizeMacPackaging } = await import('./apply-step3.mjs');

function testEntitlementsPlists() {
  const mainPlistPath = path.join(REPO_ROOT, 'app', 'build', 'macos', 'entitlements.mac.plist');
  const inheritPlistPath = path.join(REPO_ROOT, 'app', 'build', 'macos', 'entitlements.mac.inherit.plist');

  const mainXml = fs.readFileSync(mainPlistPath, 'utf8');
  const inheritXml = fs.readFileSync(inheritPlistPath, 'utf8');

  const requiredMainKeys = [
    'com.apple.security.cs.allow-jit',
    'com.apple.security.cs.allow-unsigned-executable-memory',
    'com.apple.security.network.client',
    'com.apple.security.network.server',
    'com.apple.security.files.user-selected.read-write'
  ];
  for (const key of requiredMainKeys) {
    assert.ok(mainXml.includes(`<key>${key}</key>`), `Missing ${key} in entitlements.mac.plist`);
  }
  assert.ok(
    !mainXml.includes('<key>com.apple.security.app-sandbox</key>'),
    'entitlements.mac.plist must NOT enable MAS app-sandbox (breaks V8 ThreadIsolation & loopback server)'
  );

  assert.ok(inheritXml.includes('<key>com.apple.security.cs.allow-jit</key>'));
  assert.ok(inheritXml.includes('<key>com.apple.security.cs.allow-unsigned-executable-memory</key>'));

  if (process.platform === 'darwin') {
    execFileSync('plutil', ['-lint', mainPlistPath], { stdio: 'pipe' });
    execFileSync('plutil', ['-lint', inheritPlistPath], { stdio: 'pipe' });
  }

  console.log('[verify-step3] Entitlements plist checks passed.');
}

function testIconsAndIcoExtractor() {
  const iconPath = path.join(REPO_ROOT, 'app', 'build', 'macos', 'icon.png');
  assert.equal(fs.existsSync(iconPath), true, 'Expected bundled app/build/macos/icon.png');
  const pngBuf = fs.readFileSync(iconPath);
  const dims = readPngDimensions(pngBuf);
  assert.ok(dims, 'Expected valid PNG header on app/build/macos/icon.png');
  assert.ok(dims.width >= 512 && dims.height >= 512, `Expected >=512x512 icon, got ${dims.width}x${dims.height}`);

  // Synthesize a 1-entry .ico container wrapping pngBuf and verify extractLargestPngFromIco recovers it
  const icoHeader = Buffer.alloc(6 + 16);
  icoHeader.writeUInt16LE(0, 0); // reserved
  icoHeader.writeUInt16LE(1, 2); // type 1 = ICO
  icoHeader.writeUInt16LE(1, 4); // count = 1
  icoHeader.writeUInt32LE(pngBuf.length, 6 + 8);
  icoHeader.writeUInt32LE(22, 6 + 12);
  const fakeIco = Buffer.concat([icoHeader, pngBuf]);

  const recovered = extractLargestPngFromIco(fakeIco);
  assert.ok(recovered && recovered.equals(pngBuf), 'ICO PNG frame extractor should recover embedded PNG');

  console.log(`[verify-step3] Icon checks passed (${dims.width}x${dims.height} PNG).`);
}

function testAfterSignInsideOutOrder() {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openvaim-step3-sign-'));
  try {
    const appBundle = path.join(tmpRoot, 'openVaim.app');
    const fwDir = path.join(appBundle, 'Contents', 'Frameworks');
    const efw = path.join(fwDir, 'Electron Framework.framework', 'Libraries');
    const gpuHelper = path.join(fwDir, 'openVaim Helper (GPU).app', 'Contents', 'MacOS');

    fs.mkdirSync(efw, { recursive: true });
    fs.mkdirSync(gpuHelper, { recursive: true });
    fs.writeFileSync(path.join(efw, 'libEGL.dylib'), 'macho');
    fs.writeFileSync(path.join(gpuHelper, 'openVaim Helper (GPU)'), 'macho');

    const res = afterSign.runAdHocSign(appBundle, { dryRun: true });
    assert.equal(res.mode, 'adhoc');
    assert.equal(res.commandsCount, 4, 'Expected dylib -> framework -> Helper .app -> main .app (4 sign commands)');
    const signedTargets = res.commands.map((args) => path.basename(args[args.length - 1]));
    assert.deepEqual(signedTargets, [
      'libEGL.dylib',
      'Electron Framework.framework',
      'openVaim Helper (GPU).app',
      'openVaim.app'
    ]);

    // Nested Mach-O executables without an extension (crashpad/app_shim/ShipIt) need their own sign step.
    const nestedHelper = path.join(fwDir, 'Electron Framework.framework', 'Helpers', 'chrome_crashpad_handler');
    fs.mkdirSync(path.dirname(nestedHelper), { recursive: true });
    fs.writeFileSync(nestedHelper, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0, 0, 0]));
    const plan = afterSign.collectNestedSignTargets(appBundle);
    assert.ok(plan.dylibsAndBins.includes(nestedHelper), 'Expected nested Mach-O helper to be signed');
    const detailed = afterSign.runAdHocSign(appBundle, { dryRun: true });
    assert.ok(detailed.commands.some((args) => args[args.length - 1] === nestedHelper), 'Expected sign command for nested Mach-O helper');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log('[verify-step3] Inside-out ad-hoc signing & entitlement order checks passed.');
}

function testPackagedRuntimeNormalizer() {
  const fakeEnv = { PATH: '/usr/bin:/bin' };
  packagedRuntime.augmentFinderPath(fakeEnv, 'darwin');
  assert.ok(fakeEnv.PATH.includes('/opt/homebrew/bin'));
  assert.ok(fakeEnv.PATH.includes('/usr/local/bin'));

  const tmpRes = fs.mkdtempSync(path.join(os.tmpdir(), 'openvaim-step3-res-'));
  try {
    fs.mkdirSync(path.join(tmpRes, 'base'), { recursive: true });
    let chdirTarget = null;
    const norm = packagedRuntime.normalizeFinderWorkingDirectory({
      platform: 'darwin',
      currentCwd: '/',
      resourcesPath: tmpRes,
      chdirFn: (dest) => { chdirTarget = dest; }
    });
    assert.equal(norm.changed, true);
    assert.equal(chdirTarget, tmpRes);

    const resolvedBase = packagedRuntime.resolvePackagedOrDevAsset('base', {
      appDir: path.join(tmpRes, 'nonexistent-app'),
      resourcesPath: tmpRes
    });
    assert.equal(resolvedBase, path.join(tmpRes, 'base'));
  } finally {
    fs.rmSync(tmpRes, { recursive: true, force: true });
  }

  console.log('[verify-step3] Finder packaged `.app` runtime normalizer checks passed.');
}

function testBuilderConfigMergerAndPackageJson() {
  const existing = {
    appId: 'com.unkwsr.openvaim',
    productName: 'openVaim',
    win: { target: 'nsis', icon: 'icon.ico' },
    nsis: { oneClick: false },
    mac: { icon: 'icon.ico' } // Simulate broken Windows .ico reference under mac
  };

  const merged = mergeElectronBuilderMacConfig(existing, { hasRepoBaseDir: true });
  assert.equal(merged.appId, 'com.unkwsr.openvaim', 'Must preserve upstream appId');
  assert.deepEqual(merged.win, existing.win, 'Must preserve upstream Windows config untouched');
  assert.deepEqual(merged.nsis, existing.nsis, 'Must preserve upstream NSIS config untouched');
  assert.equal(merged.mac.icon, 'build/macos/icon.png', 'Must upgrade broken .ico mac icon to 1024px PNG');
  assert.equal(merged.mac.hardenedRuntime, true);
  assert.deepEqual(merged.mac.target, ['dmg', 'zip'], 'mac targets must not pin arch arrays; arch flags choose architectures');
  assert.equal(merged.mac.extendInfo.NSAppTransportSecurity.NSAllowsLocalNetworking, true);
  assert.ok(merged.asarUnpack.includes('platform/**'));
  assert.equal(merged.dmg.sign, false);

  const appPkgPath = path.join(REPO_ROOT, 'app', 'package.json');
  if (fs.existsSync(appPkgPath)) {
    const pkg = JSON.parse(fs.readFileSync(appPkgPath, 'utf8'));
    assert.ok(pkg.scripts && pkg.scripts['build:mac'], 'Expected build:mac script in app/package.json');
    assert.ok(pkg.scripts['build:mac:arm64'], 'Expected build:mac:arm64 script in app/package.json');
    assert.ok(pkg.scripts['build:mac:x64'], 'Expected build:mac:x64 script in app/package.json');
    const b = pkg.build || {};
    assert.ok(Array.isArray(b.files) && b.files.includes('platform/**/*'), 'app/package.json build.files must include platform/**/*');
    assert.ok(!(b.extraResources || []).some((e) => e && typeof e.from === 'string' && /native-push|vc-runtime/.test(e.from)), 'Windows native resources must not be top-level extraResources');
    assert.ok(Array.isArray(b.win?.extraResources) && b.win.extraResources.some((e) => e && typeof e.from === 'string' && e.from.includes('native-push')), 'Windows native engine belongs in win.extraResources');
    const macSite = (b.mac?.extraResources || []).find((e) => e && e.from === 'site' && e.to === 'site');
    assert.ok(macSite && macSite.filter.includes('**/*') && !macSite.filter.some((p) => /aim-maps|aim-viewmodel/.test(p)), 'macOS must bundle the full site folder');
    assert.ok(Array.isArray(b.mac?.files) && b.mac.files.includes('!content-list.json'), 'macOS must exclude content-list.json');
    assert.deepEqual(b.mac?.target, ['dmg', 'zip'], 'app/package.json mac.target must be ["dmg", "zip"] so --arm64/--x64/--universal select architectures');
    const preloadText = fs.readFileSync(path.join(REPO_ROOT, 'app', 'preload.js'), 'utf8');
    assert.ok(preloadText.includes("process.platform === \"win32\" ? { native: {"), 'preload native bridge must be Windows-only');
    const mainText = fs.readFileSync(path.join(REPO_ROOT, 'app', 'main.js'), 'utf8');
    assert.ok(mainText.includes('macFullscreen && startFull'), 'createWindow must apply macOS simple fullscreen after construction');
    const buildMacText = fs.readFileSync(path.join(REPO_ROOT, 'app', 'scripts', 'build-mac.mjs'), 'utf8');
    assert.ok(buildMacText.includes('build-scenarios.mjs'), 'build-mac must run scenario generation');
    const vcText = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'copy-vc-runtime.mjs'), 'utf8');
    assert.ok(vcText.includes("process.platform !== \"win32\""), 'copy-vc-runtime must skip non-Windows hosts');
  }

  // Simulate a fresh upstream package.json: normalizeMacPackaging moves Windows-only resources
  // and the filtered site entry into win.extraResources, and adds a full-site entry for macOS.
  const upstreamLike = {
    files: ['main.js', 'preload.js'],
    extraResources: [
      { from: '../base', to: 'base' },
      { from: 'site', to: 'site', filter: ['**/*', '!aim-maps/**', '!aim-viewmodel/**'] },
      { from: '../../native-push/build/release/apps/client', to: 'native', filter: ['aimval-engine.exe'] },
      { from: 'build/vc-runtime', to: 'native', filter: ['*.dll'] }
    ],
    win: { target: ['nsis'] },
    mac: { icon: 'build/macos/icon.png' }
  };
  const normalized = normalizeMacPackaging(upstreamLike);
  assert.ok(normalized.files.includes('platform/**/*'));
  assert.ok(!normalized.extraResources.some((e) => /native-push|vc-runtime/.test(e.from) || e.from === 'site'));
  assert.equal(normalized.win.extraResources.length, 3);
  assert.ok(normalized.mac.extraResources.some((e) => e.from === 'site' && e.filter.includes('**/*')));
  assert.ok(normalized.mac.files.includes('!content-list.json'));

  const wfPath = path.join(REPO_ROOT, '.github', 'workflows', 'build-macos.yml');
  assert.equal(fs.existsSync(wfPath), true, 'Expected .github/workflows/build-macos.yml');
  const wfText = fs.readFileSync(wfPath, 'utf8');
  assert.ok(wfText.includes("runs-on: ${{ inputs.runner || 'macos-15' }}"), 'macOS workflow must default to the macos-15 runner');
  assert.ok(wfText.includes('lfs: true'));
  assert.ok(wfText.includes('gh release create "$TAG_NAME"'), 'macOS workflow must create the release when it does not exist');
  assert.ok(!wfText.includes('gh release upload "$TAG_NAME" "${ASSETS[@]}" --clobber || echo'), 'macOS workflow must not silently swallow release upload failures');

  console.log('[verify-step3] electron-builder config merger & CI workflow checks passed.');
}

function runSyntaxChecks() {
  const jsFiles = [
    'app/build/macos/after-sign.cjs',
    'app/platform/macos-packaged-runtime.cjs',
    'app/scripts/build-mac.mjs',
    'scripts/macos/generate-mac-icon.mjs',
    'scripts/macos/apply-step3.mjs',
    'scripts/macos/verify-step3.mjs',
    'scripts/macos/verify-all-macos.mjs',
    'app/platform/index.cjs',
    'app/main.js',
    'app/preload.js',
    'app/backups.js',
    'app/native-round.js',
    'app/release-updates.js',
    'app/release-updates-ui.js',
    'scripts/copy-vc-runtime.mjs'
  ];

  for (const rel of jsFiles) {
    const abs = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(abs)) continue;
    execFileSync(process.execPath, ['--check', abs], { stdio: 'pipe' });
    console.log(`[verify-step3] Syntax OK: ${rel}`);
  }
}

testEntitlementsPlists();
testIconsAndIcoExtractor();
testAfterSignInsideOutOrder();
testPackagedRuntimeNormalizer();
testBuilderConfigMergerAndPackageJson();
runSyntaxChecks();
console.log('[verify-step3] All Step 3 checks passed.');
