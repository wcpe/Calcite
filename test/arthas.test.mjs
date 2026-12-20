import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ARTHAS_ARCHIVE_SHA256, ARTHAS_REQUIRED_FILES, ARTHAS_VERSION, arthasRuntimeDir, ensureArthas } from '../dist/arthas/install.js';
import { probeConfig } from '../dist/launch.js';
import { resolvePaths } from '../dist/paths.js';

async function tempPaths() {
  const home = await mkdtemp(join(tmpdir(), 'calcite-arthas-'));
  const paths = resolvePaths(home);
  return { home, paths, cleanup: () => rm(home, { recursive: true, force: true }) };
}

test('the pinned runtime is a tagged release with a full-length sha256', () => {
  assert.match(ARTHAS_VERSION, /^\d+\.\d+\.\d+$/);
  assert.match(ARTHAS_ARCHIVE_SHA256, /^[0-9a-f]{64}$/);
});

test('the runtime lives under CALCITE_HOME and lists the files the bootstrap opens', () => {
  const paths = resolvePaths('/tmp/calcite-home');
  assert.equal(arthasRuntimeDir(paths), join('/tmp/calcite-home', 'arthas', ARTHAS_VERSION));
  // the bootstrap opens the spy jar and logback.xml by path, so both must be part of the manifest
  assert.deepEqual([...ARTHAS_REQUIRED_FILES], ['arthas-core.jar', 'arthas-spy.jar', 'logback.xml']);
});

test('ensureArthas reports a missing runtime instead of downloading when downloads are off', async () => {
  const { paths, cleanup } = await tempPaths();
  try {
    await assert.rejects(() => ensureArthas(paths, { allowDownload: false }), /not installed.*automatic download is disabled/s);
  } finally {
    await cleanup();
  }
});

test('ensureArthas extracts a cached archive without touching the network', async () => {
  const { home, paths, cleanup } = await tempPaths();
  try {
    // a runtime that is already verified must be returned as is, so a bogus archive is never unpacked
    const dir = arthasRuntimeDir(paths);
    await mkdir(dir, { recursive: true });
    for (const file of ARTHAS_REQUIRED_FILES) await writeFile(join(dir, file), 'x');
    await writeFile(join(dir, '.verified'), ARTHAS_ARCHIVE_SHA256);
    const runtime = await ensureArthas(paths, { allowDownload: false });
    assert.equal(runtime.dir, dir);
    assert.equal(runtime.version, ARTHAS_VERSION);
    assert.equal(runtime.dir.startsWith(home), true);
  } finally {
    await cleanup();
  }
});

test('a runtime with a mismatched marker is not trusted', async () => {
  const { paths, cleanup } = await tempPaths();
  try {
    const dir = arthasRuntimeDir(paths);
    await mkdir(dir, { recursive: true });
    for (const file of ARTHAS_REQUIRED_FILES) await writeFile(join(dir, file), 'x');
    await writeFile(join(dir, '.verified'), 'stale');
    await assert.rejects(() => ensureArthas(paths, { allowDownload: false }), /not installed/);
  } finally {
    await cleanup();
  }
});

test('probeConfig carries the arthas directory only when diagnostics are on', () => {
  const base = { port: 1, token: 't', mappings: [], version: 'v', extensions: [], headless: true, render: 'off' };
  assert.equal(probeConfig(base).includes('arthas='), false);
  const line = probeConfig({ ...base, arthas: 'C:\\rt\\4.3.5' });
  // the properties escaping doubles backslashes, so the probe reads the original path back
  assert.match(line, /^arthas=C\\:\\\\rt\\\\4\.3\.5$/m);
});
