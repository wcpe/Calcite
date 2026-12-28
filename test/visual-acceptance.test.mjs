import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { listSkills, readSkill, installSkills } from '../dist/skills.js';
import { parsePlan } from '../scripts/visual/plan.mjs';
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
  const sample = await readSkill(name + '/assets/singleplayer.yaml');
  const json = await readSkill(name + '/assets/singleplayer.json');
  const plan = parsePlan(sample.path, sample.content);
  assert.deepEqual(plan, JSON.parse(json.content));
  assert.equal(plan.server, undefined);
  assert.equal(plan.world.create, true);
  assert.equal(plan.out, 'visual-run');
  const ids = new Set();
  for (const row of plan.trials) validateTrial(row, ids);
  assert.deepEqual([...ids], ['jump', 'open', 'close']);
  assert.equal(await readFile(join(root, '.agents', 'skills', name, sample.path), 'utf8'), sample.content);
  assert.equal(await readFile(join(root, '.agents', 'skills', name, json.path), 'utf8'), json.content);
  assert.match(visual('--help').stdout, /render/);
  assert.match(visual('check', '--help').stdout, /\.yaml recommended/);
  assert.match(visual('record', '--help').stdout, /\.json/);
});

test('YAML and JSON support equivalent scalar types, quoted keys and UTF-8 BOM', () => {
  const source = "\uFEFF# 按键和等待时长\r\nsteps: ['+1', 100, '-1']\r\nlabel: 跳跃 # 注释\r\ncursor: false\r\nversion: '1.20'";
  const plan = { steps: ['+1', 100, '-1'], label: '跳跃', cursor: false, version: '1.20' };
  for (const ext of ['yaml', 'yml', 'YAML']) assert.deepEqual(parsePlan('input.' + ext, source), plan);
  for (const file of ['input.json', 'input.JSON', 'input']) assert.deepEqual(parsePlan(file, '\uFEFF' + JSON.stringify(plan)), plan);
  assert.deepEqual(parsePlan('plan.yml', 'one: &keys [a, b]\ntwo: *keys'), { one: ['a', 'b'], two: ['a', 'b'] });
});

test('plan loading rejects ambiguous input and reports locations without echoing private data', () => {
  for (const [file, input, error] of [
    ['bad.yaml', 'title: sample\ntitle: PRIVATE_VALUE', /第 2 行第 1 列.*键名重复/],
    ['bad.yml', 'title: PRIVATE_VALUE\n---\ntitle: next', /每份文件只允许一个计划/],
    ['bad.yaml', 'title: !unknown PRIVATE_VALUE', /不支持的标签/],
    ['bad.yaml', 'value: &a [*a]', /循环引用/],
    ['bad.yaml', 'value: .inf', /有限值/],
    ['bad.yaml', 'key: [PRIVATE_VALUE', /第 1 行/],
    ['bad.json', 'title: PRIVATE_VALUE', /JSON 计划语法/],
    ['bad.txt', '{}', /\.yaml/],
    ['bad.yml', '', /顶层/],
    ['bad.json', '[]', /顶层/],
  ]) {
    assert.throws(
      () => parsePlan(file, input),
      (err) => {
        assert.match(err.message, error);
        assert.doesNotMatch(err.message, /PRIVATE_VALUE/);
        return true;
      },
    );
  }
});

test('check and record apply the same trial validation before any client starts', async (t) => {
  const root = await tempDir(t, 'visual formats ');
  const sample = await readSkill('calcite-visual-acceptance/assets/singleplayer.json');
  const plan = JSON.parse(sample.content);
  plan.trials = [{ id: 'invalid', label: 'Too long', steps: [16000] }];
  for (const ext of ['yaml', 'yml', 'json']) {
    const file = join(root, 'test plan.' + ext);
    await writeFile(file, ext === 'json' ? JSON.stringify(plan) : stringify(plan));
    for (const command of ['check', 'record']) {
      const result = visual(command, file);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /等待时间应为/);
    }
  }
  assert.equal((await readdir(root)).length, 3);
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
