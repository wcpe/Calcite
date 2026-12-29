import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { join, resolve } from 'node:path';
import { resolvePaths } from '../dist/paths.js';
import { tempDir } from './helpers.mjs';
import {
  HMC_SHA256,
  HMC_URL,
  HMC_VERSION,
  ensureHmc,
  refreshHmcIndexes,
  hmcMinecraftProperties,
  hmcJavaHome,
  hmcListEntry,
  hmcQuote,
} from '../dist/hmc.js';

test('HeadlessMC argument quoting', () => {
  assert.equal(hmcJavaHome('C:\\Program Files\\Zulu\\zulu-25\\bin\\java.exe'), 'C:\\Program Files\\Zulu\\zulu-25');
  assert.equal(hmcJavaHome('/opt/java/bin/java'), '/opt/java');
  assert.equal(hmcQuote('-javaagent:C:\\a b\\p.jar=x'), '"-javaagent:C:\\\\a b\\\\p.jar=x"');
  assert.equal(hmcQuote('a"b'), '"a\\"b"');
  assert.equal(hmcListEntry('C:\\Java,1\\java.exe'), 'C:\\\\Java\\,1\\\\java.exe');
});

async function launcherHome(t) {
  const paths = resolvePaths(await tempDir(t, 'calcite-hmc-'));
  const env = process.env;
  process.env = { ...env, NO_PROXY: '*' };
  delete process.env.CALCITE_HMC_JAR;
  delete process.env.CALCITE_HMC_URL;
  t.after(() => {
    process.env = env;
  });
  return paths;
}

// Exercise the real download, hashing and cleanup without contacting GitHub.
async function invalidRelease(t) {
  const paths = await launcherHome(t);
  const requests = [];
  const server = http.createServer((_req, res) => res.end('not a launcher'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  t.mock.method(https, 'request', (opts) => {
    requests.push(`https://${opts.host}${opts.path}`);
    return http.request({ hostname: '127.0.0.1', port: server.address().port, path: opts.path });
  });
  return { paths, requests };
}

test('platform refresh fetches the pinned wcpe release and rejects unverified bytes before starting Java', async (t) => {
  const { paths, requests } = await invalidRelease(t);
  assert.match(HMC_VERSION, /^wcpe-v[0-9.]+(?:-[a-zA-Z0-9.-]+)?$/);
  assert.match(HMC_SHA256, /^[a-f0-9]{64}$/);
  assert.equal(HMC_URL, `https://github.com/wcpe/headlessmc/releases/download/${HMC_VERSION}/headlessmc.jar`);
  await assert.rejects(refreshHmcIndexes(paths, 'all', assert.fail), new RegExp(`SHA-256 mismatch: expected ${HMC_SHA256}`));
  assert.deepEqual(requests, [HMC_URL]);
  assert.deepEqual(await readdir(paths.hmcJars), []);
  assert.deepEqual(await readdir(paths.home), ['hmc']);
});

test('a damaged cached release is rechecked and a mirror cannot substitute a different build', async (t) => {
  const { paths, requests } = await invalidRelease(t);
  await mkdir(paths.hmcJars);
  const file = join(paths.hmcJars, `headlessmc-${HMC_VERSION}.jar`);
  await writeFile(file, 'damaged');
  await assert.rejects(ensureHmc(paths), /SHA-256 mismatch/);
  assert.equal(await readFile(file, 'utf8'), 'damaged');
  const pin = join(paths.hmcJars, 'local.sha256');
  await writeFile(pin, 'invalid');
  process.env.CALCITE_HMC_URL = 'https://mirror.example.org/headlessmc.jar';
  await assert.rejects(refreshHmcIndexes(paths, 'neoforge', assert.fail), new RegExp(`SHA-256 mismatch: expected ${HMC_SHA256}`));
  process.env.CALCITE_HMC_JAR = join(paths.home, 'explicit.jar');
  assert.equal(await ensureHmc(paths), process.env.CALCITE_HMC_JAR);
  assert.deepEqual(requests, [HMC_URL, process.env.CALCITE_HMC_URL]);
  assert.deepEqual((await readdir(paths.hmcJars)).sort(), [`headlessmc-${HMC_VERSION}.jar`, 'local.sha256']);
});

test('a local HeadlessMC pin selects only the verified build and respects explicit overrides', async (t) => {
  const paths = await launcherHome(t);
  await mkdir(paths.hmcJars);
  const digest = createHash('sha256').update('build').digest('hex');
  const pin = join(paths.hmcJars, 'local.sha256');
  const file = join(paths.hmcJars, `headlessmc-${digest}.jar`);
  await writeFile(pin, digest + '\n');
  await assert.rejects(ensureHmc(paths), { code: 'ENOENT' });
  await writeFile(file, 'build');
  assert.equal(await ensureHmc(paths), file);
  await writeFile(file, 'different');
  await assert.rejects(ensureHmc(paths), /SHA-256 mismatch/);
  await assert.rejects(refreshHmcIndexes(paths, 'all', assert.fail), /SHA-256 mismatch/);
  await writeFile(pin, '../other');
  await assert.rejects(ensureHmc(paths), /Invalid HeadlessMC SHA-256/);
  process.env.CALCITE_HMC_JAR = './custom.jar';
  assert.equal(await ensureHmc(paths), resolve('custom.jar'));
});

test('only the shared Minecraft directory and public indexes are derived from the game installation', () => {
  const props = hmcMinecraftProperties('/mc');
  assert.equal(props['hmc.files.mc'], '/mc');
  assert.equal(props['hmc.version-index.directory'], join('/mc', '.calcite', 'version-index'));
  assert.equal(props['hmc.files.location'], undefined);
  assert.equal(props['hmc.updater.enabled'], 'false');
  assert.equal(props['hmc.java.check-for-updates'], 'false');
});
