#!/usr/bin/env node
/**
 * Step 3 (open-aim macOS port): Deterministic macOS Icon Generator (`.icns` + 1024px `.png`).
 *
 * Searches the repo for an existing brand icon (`app/icon.png`, `app/build/icon.png`,
 * `app/icon.ico` with embedded PNG frames, or `app/build/macos/icon.png`).
 *  - Ensures a valid >=512x512 PNG exists at `app/build/macos/icon.png` for `electron-builder`.
 *  - On macOS (`darwin`) when `sips` and `iconutil` are available, generates a full
 *    multi-resolution Retina `app/build/macos/icon.icns` (16x16 through 512x512@2x).
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function readPngDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) return null;
  if (!buf.subarray(0, 8).equals(PNG_SIG)) return null;
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  return { width, height };
}

/**
 * Extracts the largest embedded PNG frame from a Windows `.ico` file if one exists
 * (256x256 Vista+ `.ico` files store raw PNG frames directly inside the directory table).
 */
export function extractLargestPngFromIco(icoBuffer) {
  if (!Buffer.isBuffer(icoBuffer) || icoBuffer.length < 22) return null;
  const reserved = icoBuffer.readUInt16LE(0);
  const type = icoBuffer.readUInt16LE(2);
  const count = icoBuffer.readUInt16LE(4);
  if (reserved !== 0 || type !== 1 || count < 1 || count > 64) return null;

  let bestPng = null;
  let bestArea = 0;

  for (let i = 0; i < count; i++) {
    const entryOffset = 6 + i * 16;
    if (entryOffset + 16 > icoBuffer.length) break;
    const bytesInRes = icoBuffer.readUInt32LE(entryOffset + 8);
    const imageOffset = icoBuffer.readUInt32LE(entryOffset + 12);
    if (imageOffset + bytesInRes > icoBuffer.length || bytesInRes < 24) continue;

    const slice = icoBuffer.subarray(imageOffset, imageOffset + bytesInRes);
    const dims = readPngDimensions(slice);
    if (dims) {
      const area = dims.width * dims.height;
      if (area > bestArea) {
        bestArea = area;
        bestPng = Buffer.from(slice);
      }
    }
  }

  return bestPng;
}

export function ensureMacIcons({ repoRoot = REPO_ROOT, quiet = false } = {}) {
  const outDir = path.join(repoRoot, 'app', 'build', 'macos');
  fs.mkdirSync(outDir, { recursive: true });

  const bundledFallbackPng = path.join(outDir, 'icon.png');
  const outIcns = path.join(outDir, 'icon.icns');

  // Check if upstream repo already has a custom 512+ PNG icon
  const pngCandidates = [
    path.join(repoRoot, 'app', 'icon.png'),
    path.join(repoRoot, 'app', 'build', 'icon.png'),
    path.join(repoRoot, 'app', 'assets', 'icon.png'),
    bundledFallbackPng
  ];

  let chosenPngPath = null;
  let chosenDims = null;

  for (const candidate of pngCandidates) {
    if (!fs.existsSync(candidate)) continue;
    const dims = readPngDimensions(fs.readFileSync(candidate));
    if (dims && dims.width >= 512 && dims.height >= 512) {
      chosenPngPath = candidate;
      chosenDims = dims;
      break;
    }
  }

  // If upstream only has an `.ico` file and no custom 512+ PNG (other than our fallback),
  // check if the `.ico` contains a large PNG frame we can upscale cleanly via sips on macOS.
  if (!chosenPngPath) {
    const icoCandidates = [
      path.join(repoRoot, 'app', 'icon.ico'),
      path.join(repoRoot, 'app', 'build', 'icon.ico')
    ];
    for (const icoPath of icoCandidates) {
      if (!fs.existsSync(icoPath)) continue;
      const extracted = extractLargestPngFromIco(fs.readFileSync(icoPath));
      if (extracted) {
        const tmpExtracted = path.join(outDir, 'extracted-from-ico.png');
        fs.writeFileSync(tmpExtracted, extracted);
        if (process.platform === 'darwin') {
          try {
            execFileSync('sips', ['-z', '1024', '1024', tmpExtracted, '--out', bundledFallbackPng], { stdio: 'pipe' });
            chosenPngPath = bundledFallbackPng;
            chosenDims = readPngDimensions(fs.readFileSync(bundledFallbackPng));
          } catch (_) {}
        }
        try { fs.rmSync(tmpExtracted, { force: true }); } catch (_) {}
        if (chosenPngPath) break;
      }
    }
  }

  if (!chosenPngPath) {
    throw new Error(`No valid >=512x512 PNG icon found (checked ${bundledFallbackPng}).`);
  }

  if (path.resolve(chosenPngPath) !== path.resolve(bundledFallbackPng)) {
    fs.copyFileSync(chosenPngPath, bundledFallbackPng);
  }

  let icnsGenerated = fs.existsSync(outIcns);

  if (process.platform === 'darwin') {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openvaim-iconset-'));
    const iconsetDir = path.join(tmpRoot, 'icon.iconset');
    fs.mkdirSync(iconsetDir, { recursive: true });

    const sizes = [
      ['icon_16x16.png', 16],
      ['icon_16x16@2x.png', 32],
      ['icon_32x32.png', 32],
      ['icon_32x32@2x.png', 64],
      ['icon_128x128.png', 128],
      ['icon_128x128@2x.png', 256],
      ['icon_256x256.png', 256],
      ['icon_256x256@2x.png', 512],
      ['icon_512x512.png', 512],
      ['icon_512x512@2x.png', 1024]
    ];

    try {
      for (const [filename, px] of sizes) {
        execFileSync(
          'sips',
          ['-z', String(px), String(px), bundledFallbackPng, '--out', path.join(iconsetDir, filename)],
          { stdio: 'pipe' }
        );
      }
      execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', outIcns], { stdio: 'pipe' });
      icnsGenerated = fs.existsSync(outIcns);
      if (!quiet && icnsGenerated) {
        console.log(`[generate-mac-icon] Built Retina icon.icns at ${path.relative(repoRoot, outIcns)}`);
      }
    } catch (err) {
      if (!quiet) {
        console.warn(`[generate-mac-icon] sips/iconutil skipped (${err.message}); electron-builder will use 1024x1024 icon.png.`);
      }
    } finally {
      try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch (_) {}
    }
  } else if (!quiet) {
    console.log(`[generate-mac-icon] Verified ${chosenDims.width}x${chosenDims.height} icon.png (native .icns builds automatically on macOS).`);
  }

  return {
    pngPath: bundledFallbackPng,
    icnsPath: icnsGenerated ? outIcns : null,
    dimensions: chosenDims
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  ensureMacIcons();
}
