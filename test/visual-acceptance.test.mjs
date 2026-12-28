import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { listSkills, readSkill, installSkills } from '../dist/skills.js';
import { evidenceMode, validateTrial } from '../scripts/visual/capture.mjs';
import { serverLog } from '../scripts/visual/server-log.mjs';
import { flight, dodge } from '../scripts/visual/movement.mjs';
import { tempDir } from './helpers.mjs';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const visual = (...args) => spawnSync(process.execPath, [cli, 'visual', ...args], { encoding: 'utf8', timeout: 15000 });
const python = process.platform === 'win32' ? 'python' : 'python3';
const canRender = spawnSync(python, ['-c', 'import hashlib; assert hasattr(hashlib, "file_digest")']).status === 0;

test('visual skill can be discovered, read and installed independently of the plugin', async (t) => {
  const root = await tempDir(t, 'visual-skill-');
  const name = 'calcite-visual-acceptance';
  assert.ok((await listSkills()).some((s) => s.name === name));
  const read = await readSkill(name + '/references/recording.md');
  assert.match(read.content, /calcite visual check/);
  await installSkills({ project: true, root });
  assert.equal(await readFile(join(root, '.agents', 'skills', name, read.path), 'utf8'), read.content);
  const sample = await readSkill(name + '/assets/singleplayer.json');
  const plan = JSON.parse(sample.content);
  assert.equal(plan.server, undefined);
  assert.equal(plan.world.create, true);
  assert.equal(plan.out, 'visual-run');
  const ids = new Set();
  for (const row of plan.trials) validateTrial(row, ids);
  assert.deepEqual([...ids], ['jump', 'open', 'close']);
  assert.equal(await readFile(join(root, '.agents', 'skills', name, sample.path), 'utf8'), sample.content);
  assert.match(visual('--help').stdout, /render/);
});

test('preflight rejects conflicting plans and unbalanced inputs before opening a client', async (t) => {
  const root = await tempDir(t, 'visual-plan-');
  const file = join(root, 'plan.json');
  const trial = { id: 'test', label: 'Test', steps: ['+w', 100, '-w'] };
  assert.equal(evidenceMode(), 'both');
  for (const mode of ['video', 'screenshots', 'both']) assert.equal(evidenceMode(mode), mode);
  assert.throws(() => evidenceMode('audio'));
  for (const invalid of [{ steps: ['+w'] }, { steps: ['-w'] }, { shotMs: 5000 }, { id: '../file' }, { allowScreen: 'false' }]) {
    assert.throws(() => validateTrial({ ...trial, ...invalid }, new Set()));
  }
  const plan = {
    instance: 'local',
    server: 'localhost',
    target: 'test',
    version: '1.20.1',
    player: 'Tester',
    mode: 'creative',
    title: 'Run',
    windowTitle: 'Window',
    out: join(root, 'captured'),
  };
  for (const [extra, pattern] of [
    [{ trials: [] }, /至少需要/],
    [{ trials: [trial, trial] }, /重复/],
    [{ trials: [trial], scenario: 'flight' }, /请选择/],
  ]) {
    await writeFile(file, JSON.stringify({ ...plan, ...extra }));
    const result = visual('check', file);
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
  }
  assert.deepEqual(await readdir(root), ['plan.json']);
});

test('movement scenarios stop on failed lift and reset before every dodge control', async () => {
  const calls = [];
  const trial = async (t) => {
    calls.push(t.id);
    return { history: [[0, 0, 0, 0, 0, 0, 0, 1]] };
  };
  await flight()({ trial });
  assert.deepEqual(calls, ['takeoff']);
  await dodge({ reset: async () => calls.push('reset') })({ trial, gap: async (_, reset) => reset() });
  assert.deepEqual(
    calls.slice(1),
    ['solo', 'jump', 'default', 'walk', 'forward'].flatMap((id) => ['reset', id]),
  );
});

test('server readback filters previous events and other players, and keeps ambiguous evidence', async (t) => {
  const path = join(await tempDir(t, 'visual-log-'), 'server.log');
  const uuid = '12345678-1111-2222-3333-0123456789ab';
  const line = '[ACT] actor=' + uuid + ' action=dodge_back started=true observer=AnotherPlayer\n';
  await writeFile(path, line);
  const log = serverLog({ path, uuid, player: 'Tester' });
  const row = { id: 'test' };
  await log.beforeTrial(row);
  await appendFile(path, line.replace(uuid, 'other') + line);
  const result = await log.observe(row);
  assert.equal(result.action, 'dodge_back');
  assert.deepEqual(result.evidence, ['action=dodge_back started=true']);
  await log.beforeTrial(row);
  await appendFile(path, '[RULE] actor=' + uuid.toUpperCase() + ' entry=dodge context=AnotherPlayer NoMatch\n');
  assert.deepEqual(await log.observe(row), { action: 'NoMatch', evidence: ['entry=dodge NoMatch'] });
  await log.beforeTrial(row);
  await appendFile(path, line + line);
  assert.equal((await log.observe(row)).action, undefined);
});

test(
  'native screenshots produce a self-contained report without a movie, fabricated verdict or overwritten evidence',
  { skip: !canRender },
  async (t) => {
    const dir = await tempDir(t, 'visual-images-');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBgNcbxlEAAAAASUVORK5CYII=', 'base64');
    const images = ['before', 'during', 'after'].map((phase, i) => ({ phase, requestedMs: 200 * i, receivedMs: 200 * i + 5 }));
    for (const { phase } of images) await writeFile(join(dir, 'open-' + phase + '.png'), png);
    const run = {
      title: '界面测试 <script>alert(1)</script>',
      evidence: 'screenshots',
      trials: [
        {
          id: 'open',
          label: 'Inventory',
          startMs: 100,
          endMs: 380,
          images,
          history: [
            [0, 1, 2, 3, 0, 0, 0, 1],
            [280, 2, 2, 3, 0, 0, 0, 1],
          ],
        },
      ],
    };
    const target = join(dir, 'report');
    const file = join(dir, 'run.json');
    await writeFile(file, JSON.stringify(run));
    const result = visual('render', dir, '--out', target, '--pack');
    assert.equal(result.status, 0, result.stderr);
    const files = await readdir(target);
    assert.ok(files.includes('evidence.zip') && !files.includes('review.mp4'));
    const evidence = JSON.parse(await readFile(join(target, 'evidence.json'), 'utf8'));
    assert.equal(evidence.trials[0].frames.length, 3);
    assert.deepEqual(evidence.trials[0].metrics.deltaXYZ, [1, 0, 0]);
    const html = await readFile(join(target, 'index.html'), 'utf8');
    assert.match(html, /待核对/);
    assert.ok(html.includes('界面测试'));
    assert.doesNotMatch(html, /<script>|<video/);
    assert.equal(visual('render', dir, '--out', target).status, 1);
    assert.equal(visual('render', dir, '--out', join(dir, 'invalid'), '--evidence', 'video').status, 1);
    await writeFile(file, JSON.stringify({ ...run, incomplete: true }));
    assert.equal(visual('render', dir, '--out', join(dir, 'partial')).status, 1);
  },
);
