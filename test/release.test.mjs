import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { tempDir } from './helpers.mjs';

const script = fileURLToPath(new URL('../scripts/set-version-from-tag.mjs', import.meta.url));

async function runRelease(t, tag, overrides = {}) {
  const cwd = await tempDir(t, 'calcite-release-');
  const path = (file) => join(cwd, file);
  const pkg = { name: '@wcpe/calcite', version: '0.1.0' };
  const lock = { ...pkg, packages: { '': pkg, 'node_modules/example': { version: '1.2.3' } } };
  writeFileSync(path('package.json'), JSON.stringify(pkg));
  writeFileSync(path('package-lock.json'), JSON.stringify(lock));
  writeFileSync(path('CHANGELOG.md'), '# History\r\n## 0.7.0-beta.1\r\nBeta\r\n## 0.7.0\r\n\r\n正式版\r\n## 0.6.0\r\nOld\r\n');
  const env = {
    ...process.env,
    GITHUB_OUTPUT: path('outputs'),
    RUNNER_TEMP: cwd,
    RELEASE_TAG: tag,
    GITHUB_REF_TYPE: 'tag',
    GITHUB_REF_NAME: tag,
    INPUT_DIST_TAG: '',
    ...overrides,
  };
  const result = spawnSync(process.execPath, [script, '--release'], { cwd, env, encoding: 'utf8' });
  const read = (file) => (existsSync(path(file)) ? readFileSync(path(file), 'utf8') : '');
  return {
    ...result,
    pkg: JSON.parse(read('package.json')),
    lock: JSON.parse(read('package-lock.json')),
    outputs: read('outputs'),
    notes: read('release-notes.md'),
  };
}

test('a stable tag overrides both manifests and selects only the exact changelog section', async (t) => {
  const r = await runRelease(t, 'v0.7.0');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.pkg.version, '0.7.0');
  assert.equal(r.lock.version, '0.7.0');
  assert.deepEqual(r.lock.packages[''], r.pkg);
  assert.equal(r.lock.packages['node_modules/example'].version, '1.2.3');
  assert.equal(r.outputs, 'version=0.7.0\ntag=v0.7.0\nprerelease=false\ndist_tag=latest\nhas_notes=true\n');
  assert.equal(r.notes, '正式版\n');
});

test('prereleases use next and manual releases can override the distribution tag', async (t) => {
  const beta = await runRelease(t, 'v0.7.0-beta.1');
  assert.equal(beta.status, 0, beta.stderr);
  assert.match(beta.outputs, /prerelease=true\ndist_tag=next\n/);
  assert.equal(beta.notes, 'Beta\n');
  const manual = await runRelease(t, 'v0.8.0-rc.1', { GITHUB_REF_TYPE: 'branch', GITHUB_REF_NAME: 'main', INPUT_DIST_TAG: 'rc' });
  assert.equal(manual.status, 0, manual.stderr);
  assert.match(manual.outputs, /dist_tag=rc\nhas_notes=false\n/);
  assert.equal(manual.notes, '');
});

test('invalid or mismatched refs fail before touching package files or writing outputs', async (t) => {
  for (const [tag, overrides] of [
    ['main'],
    ['v0.7.0-01'],
    ['v0.7.0', { GITHUB_REF_NAME: 'v0.7.1' }],
    ['v0.7.0', { INPUT_DIST_TAG: 'next\nhas_notes=true' }],
  ]) {
    const r = await runRelease(t, tag, overrides);
    assert.notEqual(r.status, 0);
    assert.equal(r.pkg.version, '0.1.0');
    assert.equal(r.lock.version, '0.1.0');
    assert.equal(r.outputs, '');
  }
});
