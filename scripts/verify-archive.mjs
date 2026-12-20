/* global process */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import JSZip from 'jszip';

const REQUIRED_FILES = [
  'manifest.json',
  'popup.html',
  'content.js',
  'background.js',
  'assets/sql-wasm.wasm',
  'icons/icon-48.png',
  'icons/icon-128.png',
];

const FORBIDDEN_PATTERNS = [
  /(^|\/)\.env($|\.)/i,
  /\.map$/i,
  /\.ts$/i,
  /(^|\/)node_modules\//i,
  /(^|\/)tests?\//i,
  /(^|\/)specs?\//i,
  /\.pem$/i,
  /\.key$/i,
];

function readPngDimensions(bytes, fileLabel) {
  const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < pngSignature.length; i++) {
    assert.equal(bytes[i], pngSignature[i], `${fileLabel} is not a valid PNG file`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrType = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  assert.equal(ihdrType, 'IHDR', `${fileLabel} missing IHDR chunk`);
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false),
  };
}

async function main() {
  const root = process.cwd();
  const distDir = resolve(root, 'dist');
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  const artifactsDir = mkdtempSync(join(tmpdir(), 'duovocab-archive-'));

  try {
    const webExtBin = resolve(
      root,
      'node_modules',
      '.bin',
      process.platform === 'win32' ? 'web-ext.cmd' : 'web-ext',
    );
    execFileSync(
      webExtBin,
      ['build', '--source-dir', distDir, '--artifacts-dir', artifactsDir, '--overwrite-dest'],
      { stdio: 'inherit', shell: process.platform === 'win32' },
    );

    const zips = readdirSync(artifactsDir).filter((name) => name.endsWith('.zip'));
    assert.equal(zips.length, 1, `Expected 1 zip archive in ${artifactsDir}, found ${zips.length}`);
    const zipPath = join(artifactsDir, zips[0]);
    const zipData = readFileSync(zipPath);
    const zip = await JSZip.loadAsync(zipData);
    const entries = Object.keys(zip.files).filter((name) => !zip.files[name]?.dir);

    for (const reqFile of REQUIRED_FILES) {
      assert.ok(entries.includes(reqFile), `Missing required archive file: ${reqFile}`);
    }

    for (const entry of entries) {
      for (const forbidden of FORBIDDEN_PATTERNS) {
        assert.ok(!forbidden.test(entry), `Forbidden file found in archive: ${entry}`);
      }
    }

    const manifestRaw = await zip.file('manifest.json').async('string');
    const manifest = JSON.parse(manifestRaw);
    assert.equal(manifest.manifest_version, 3, 'manifest_version must be 3');
    assert.equal(
      manifest.version,
      pkg.version,
      `manifest.version (${manifest.version}) must match package.json version (${pkg.version})`,
    );
    assert.equal(
      manifest.content_security_policy?.extension_pages,
      "script-src 'self' 'wasm-unsafe-eval'; object-src 'self';",
      'Unexpected extension CSP',
    );

    const icon48Bytes = await zip.file('icons/icon-48.png').async('uint8array');
    const icon128Bytes = await zip.file('icons/icon-128.png').async('uint8array');
    assert.deepEqual(
      readPngDimensions(icon48Bytes, 'icons/icon-48.png'),
      { width: 48, height: 48 },
      'icons/icon-48.png must be 48x48 pixels',
    );
    assert.deepEqual(
      readPngDimensions(icon128Bytes, 'icons/icon-128.png'),
      { width: 128, height: 128 },
      'icons/icon-128.png must be 128x128 pixels',
    );

    for (const jsFile of ['background.js', 'content.js']) {
      const content = await zip.file(jsFile).async('string');
      assert.ok(!/GOCSPX-[A-Za-z0-9_-]+/.test(content), `Potential OAuth secret in ${jsFile}`);
    }

    process.stdout.write(
      `PASS: Verified ${zips[0]} (${entries.length} files, v${manifest.version}, icons 48x48 & 128x128, zero forbidden files).\n`,
    );
  } finally {
    rmSync(artifactsDir, { recursive: true, force: true });
  }
}

await main();
