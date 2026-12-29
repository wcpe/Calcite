import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, readdir, stat, utimes, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { getManifest, resolveVersion } from '../dist/mojang.js';
import { resolvePaths } from '../dist/paths.js';
import { tempDir } from './helpers.mjs';

const day = 24 * 60 * 60_000;

function manifest(...ids) {
  return {
    latest: { release: ids[0], snapshot: ids[0] },
    versions: ids.map((id) => ({
      id,
      type: 'release',
      url: 'https://example.invalid/' + id + '.json',
      sha1: 'a'.repeat(40),
      releaseTime: '2026-01-01T00:00:00Z',
    })),
  };
}

// Route the real request and response handling to a local fixture, without changing the production URL.
async function fixture(t, age = 1) {
  const paths = resolvePaths(await tempDir(t, 'calcite-manifest-'));
  await mkdir(paths.meta);
  const file = join(paths.meta, 'version_manifest_v2.json');
  const old = manifest('1.20.1');
  if (age !== null) {
    await writeFile(file, JSON.stringify(old));
    const then = new Date(Date.now() - age * day);
    await utimes(file, then, then);
  }
  const remote = { count: 0, status: 200, body: JSON.stringify(manifest('1.21.1', '1.20.1')) };
  const server = http.createServer((_req, res) => {
    remote.count++;
    res.writeHead(remote.status);
    res.end(remote.body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const previous = process.env.NO_PROXY;
  process.env.NO_PROXY = '*';
  t.after(() => (previous === undefined ? delete process.env.NO_PROXY : (process.env.NO_PROXY = previous)));
  t.mock.method(https, 'request', (opts) => {
    assert.equal(opts.host, 'piston-meta.mojang.com');
    return http.request({ hostname: '127.0.0.1', port: server.address().port, path: opts.path });
  });
  return { paths, file, old, remote };
}

test('179-day-old indexes are reused for exact versions and aliases without extending freshness', async (t) => {
  const { paths, file, old, remote } = await fixture(t, 179);
  const before = (await stat(file)).mtimeMs;
  assert.deepEqual(await getManifest(paths), old);
  for (const id of ['1.20.1', 'latest', 'release', 'latest-release', 'snapshot', 'latest-snapshot']) {
    assert.equal((await resolveVersion(paths, id)).id, '1.20.1');
  }
  assert.equal(remote.count, 0);
  assert.equal((await stat(file)).mtimeMs, before);
});

test('an expired index is refreshed once and the next read reuses the result', async (t) => {
  const { paths, file, remote } = await fixture(t, 181);
  assert.equal((await resolveVersion(paths, 'release')).id, '1.21.1');
  assert.equal((await getManifest(paths)).latest.release, '1.21.1');
  assert.equal(remote.count, 1);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), JSON.parse(remote.body));
  assert.deepEqual(await readdir(paths.meta), ['version_manifest_v2.json']);
});

test('small file clock differences are tolerated but a far-future timestamp triggers a refresh', async (t) => {
  const { paths, file, old, remote } = await fixture(t);
  const modified = (await stat(file)).mtimeMs;
  let now = Math.floor(modified) - 16;
  t.mock.method(Date, 'now', () => now);
  assert.deepEqual(await getManifest(paths), old);
  assert.equal(remote.count, 0);
  assert.equal((await stat(file)).mtimeMs, modified);
  now -= day;
  assert.equal((await getManifest(paths)).latest.release, '1.21.1');
  assert.equal(remote.count, 1);
});

test('a manual refresh replaces a fresh file, while a newly requested id triggers only one lookup', async (t) => {
  const { paths, remote } = await fixture(t);
  assert.equal((await resolveVersion(paths, '1.21.1')).id, '1.21.1');
  assert.equal(remote.count, 1);
  remote.body = JSON.stringify(manifest('1.21.2', '1.21.1', '1.20.1'));
  const statuses = [];
  const fresh = await getManifest(paths, { refresh: true, onRefresh: (s) => statuses.push(s) });
  assert.deepEqual(statuses, ['updated']);
  assert.equal(fresh.latest.release, '1.21.2');
  assert.equal(remote.count, 2);
  await assert.rejects(resolveVersion(paths, 'never-released'), /Unknown Minecraft version/);
  assert.equal(remote.count, 3);
});

test('invalid or unavailable updates leave the previous manifest and its modification time intact', async (t) => {
  const { paths, file, old, remote } = await fixture(t, 181);
  const before = (await stat(file)).mtimeMs;
  const statuses = [];
  const broken = manifest('1.21.1');
  broken.versions[0].sha1 = '';
  const responses = ['{', 'null', '{}', '{"versions":[]}', JSON.stringify({ ...old, latest: {} }), JSON.stringify(broken)];
  for (const body of responses) {
    remote.body = body;
    assert.deepEqual(await getManifest(paths, { refresh: true, onRefresh: (s) => statuses.push(s) }), old);
  }
  remote.status = 503;
  assert.deepEqual(await getManifest(paths), old);
  await assert.rejects(getManifest(paths, { refresh: true, allowFallback: false }), /HTTP 503/);
  assert.equal(remote.count, responses.length + 2);
  assert.deepEqual(
    statuses,
    responses.map(() => 'cached'),
  );
  assert.equal((await stat(file)).mtimeMs, before);
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(old));
  assert.deepEqual(await readdir(paths.meta), ['version_manifest_v2.json']);
});

test('a cold or corrupt manifest cannot masquerade as a successful fallback', async (t) => {
  const { paths, file, remote } = await fixture(t, null);
  remote.body = '{}';
  await assert.rejects(getManifest(paths, { refresh: true }), /Invalid Mojang/);
  assert.deepEqual(await readdir(paths.meta), []);
  await writeFile(file, 'null');
  await assert.rejects(getManifest(paths, { refresh: true }), /Invalid Mojang/);
  remote.body = JSON.stringify(manifest('1.20.1'));
  assert.equal((await getManifest(paths)).latest.release, '1.20.1');
});

test('an update missing the currently requested version keeps the installed version usable', async (t) => {
  const { paths, file, old, remote } = await fixture(t, 181);
  remote.body = JSON.stringify(manifest('1.21.1'));
  assert.equal((await resolveVersion(paths, '1.20.1')).id, '1.20.1');
  assert.equal(remote.count, 1);
  assert.equal(await readFile(file, 'utf8'), JSON.stringify(old));
});

test('listing and Mojang refresh work independently of a broken HeadlessMC pin', async (t) => {
  const paths = resolvePaths(await tempDir(t, 'calcite-versions-'));
  await mkdir(paths.meta);
  await mkdir(paths.hmcJars);
  await writeFile(join(paths.meta, 'version_manifest_v2.json'), JSON.stringify(manifest('1.20.1')));
  await writeFile(join(paths.hmcJars, 'local.sha256'), 'invalid');

  const connections = [];
  const proxy = http.createServer();
  proxy.on('connect', (req, socket) => {
    connections.push(req.url);
    socket.end('HTTP/1.1 503 Unavailable\r\n\r\n');
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => proxy.close());
  const env = { ...process.env, CALCITE_HOME: paths.home, HTTPS_PROXY: `http://127.0.0.1:${proxy.address().port}`, NO_PROXY: 'localhost' };
  delete env.CALCITE_HMC_JAR;
  delete env.CALCITE_HMC_URL;
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const versions = (...args) => promisify(execFile)(process.execPath, [cli, 'versions', ...args], { env, timeout: 15000 });
  assert.match((await versions()).stdout, /latest release 1\.20\.1/);
  assert.deepEqual(connections, []);
  assert.match((await versions('--refresh', 'mojang')).stdout, /mojang: refresh failed, using cached index/);
  await assert.rejects(versions('--refresh'), (err) => {
    assert.equal(err.code, 1);
    assert.match(err.stderr, /Invalid HeadlessMC SHA-256/);
    assert.match(err.stdout, /mojang: refresh failed, using cached index/);
    return true;
  });
  assert.deepEqual(connections, ['piston-meta.mojang.com:443', 'piston-meta.mojang.com:443']);
});
