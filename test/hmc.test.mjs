import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolvePaths } from '../dist/paths.js';
import { ensureHmc, refreshHmcIndexes, hmcMinecraftProperties, hmcJavaHome, hmcListEntry, hmcQuote } from '../dist/hmc.js';

test('HeadlessMC argument quoting', () => {
  assert.equal(hmcJavaHome('C:\\Program Files\\Zulu\\zulu-25\\bin\\java.exe'), 'C:\\Program Files\\Zulu\\zulu-25');
  assert.equal(hmcJavaHome('/opt/java/bin/java'), '/opt/java');
  assert.equal(hmcQuote('-javaagent:C:\\a b\\p.jar=x'), '"-javaagent:C:\\\\a b\\\\p.jar=x"');
  assert.equal(hmcQuote('a"b'), '"a\\"b"');
  assert.equal(hmcListEntry('C:\\Java,1\\java.exe'), 'C:\\\\Java\\,1\\\\java.exe');
});

test('a local HeadlessMC pin selects only the verified build and respects explicit overrides', async (t) => {
  const paths = resolvePaths(await mkdtemp(join(tmpdir(), 'calcite-hmc-')));
  const env = process.env;
  process.env = { ...env };
  delete process.env.CALCITE_HMC_JAR;
  delete process.env.CALCITE_HMC_URL;
  t.after(async () => {
    process.env = env;
    await rm(paths.home, { recursive: true, force: true });
  });
  const messages = [];
  await refreshHmcIndexes(paths, 'all', (line) => messages.push(line));
  assert.match(messages[0], /Mojang manifest only/);
  await assert.rejects(refreshHmcIndexes(paths, 'neoforge', assert.fail), /local HeadlessMC build/);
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
  process.env.CALCITE_HMC_JAR = '/custom.jar';
  assert.equal(await ensureHmc(paths), '/custom.jar');
});

test('only the shared Minecraft directory and public indexes are derived from the game installation', () => {
  const props = hmcMinecraftProperties('/mc');
  assert.equal(props['hmc.files.mc'], '/mc');
  assert.equal(props['hmc.version-index.directory'], join('/mc', '.calcite', 'version-index'));
  assert.equal(props['hmc.files.location'], undefined);
  assert.equal(props['hmc.updater.enabled'], 'false');
  assert.equal(props['hmc.java.check-for-updates'], 'false');
});
