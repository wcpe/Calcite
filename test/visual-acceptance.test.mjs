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
import { zipEntries } from '../dist/zip.js';
import { tempDir } from './helpers.mjs';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const visual = (...args) => spawnSync(process.execPath, [cli, 'visual', ...args], { encoding: 'utf8', timeout: 15000 });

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
  assert.deepEqual([...ids], ['initial']);
  assert.deepEqual(plan.trials[0].steps, []);
  const review = await readSkill(name + '/assets/review.yaml');
  assert.deepEqual(parsePlan(review.path, review.content), JSON.parse((await readSkill(name + '/assets/review.json')).content));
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
    [{ trials: [trial], scenario: 'legacy' }, /trials/],
  ]) {
    await writeFile(file, JSON.stringify({ ...plan, ...extra }));
    const result = visual('check', file);
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
  }
  assert.deepEqual(await readdir(root), ['plan.json']);
});

test('mouse moves require explicit screen access and relative coordinates', () => {
  const trial = { id: 'one', label: '一', allowScreen: true, steps: [{ move: [0, 0.5] }, '+mouse1', 100, '-mouse1'] };
  validateTrial(trial, new Set());
  assert.throws(() => validateTrial({ ...trial, allowScreen: false }, new Set()), /allowScreen/);
  for (const move of [[-1, 0], [0.6, 2], [0.4], [0.5, '1'], null])
    assert.throws(() => validateTrial({ ...trial, steps: [{ move }] }, new Set()), /move/);
});

test('capture accepts arbitrary checks without pre-filling results or requiring input', () => {
  const t = { id: 'status', label: '状态', steps: [], checks: ['内容完整'], pauseBefore: '确认视图' };
  validateTrial(t, new Set());
  assert.throws(() => validateTrial({ ...t, checks: [{ label: '内容完整', verdict: '通过' }] }, new Set()), /检查项/);
  assert.throws(() => validateTrial({ ...t, pauseBefore: true }, new Set()), /pauseBefore/);
});

test('server readback filters previous events and other players, and keeps ambiguous evidence', async (t) => {
  const path = join(await tempDir(t, 'visual-log-'), 'server.log');
  const uuid = '12345678-1111-2222-3333-0123456789ab';
  const line = '[ACT] actor=' + uuid + ' action=custom_rule started=true observer=AnotherPlayer\n';
  await writeFile(path, line);
  const log = serverLog({ path, uuid, player: 'Tester' });
  const row = { id: 'test' };
  await log.beforeTrial(row);
  await appendFile(path, line.replace(uuid, 'other') + line);
  const result = await log.observe(row);
  assert.equal(result.action, 'custom_rule');
  assert.deepEqual(result.evidence, ['action=custom_rule started=true']);
  await log.beforeTrial(row);
  await appendFile(path, '[RULE] actor=' + uuid.toUpperCase() + ' entry=custom_rule context=AnotherPlayer NoMatch\n');
  assert.deepEqual(await log.observe(row), { action: 'NoMatch', evidence: ['entry=custom_rule NoMatch'] });
  await log.beforeTrial(row);
  await appendFile(path, line + line);
  assert.equal((await log.observe(row)).action, undefined);
});

test('native screenshots produce a self-contained report without a movie, fabricated verdict or overwritten evidence', async (t) => {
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
  assert.deepEqual((await zipEntries(join(target, 'evidence.zip'))).sort(), [
    'evidence.json',
    'index.html',
    'open-after.png',
    'open-before.png',
    'open-during.png',
  ]);
  assert.deepEqual(evidence.trials[0].metrics.deltaXYZ, [1, 0, 0]);
  const html = await readFile(join(target, 'index.html'), 'utf8');
  assert.match(html, /待核对/);
  assert.ok(html.includes('界面测试'));
  assert.doesNotMatch(html, /<script>|<video/);
  assert.equal(visual('render', dir, '--out', target).status, 1);
  assert.equal(visual('render', dir, '--out', join(dir, 'invalid'), '--evidence', 'video').status, 1);
  await writeFile(file, JSON.stringify({ ...run, incomplete: true }));
  assert.equal(visual('render', dir, '--out', join(dir, 'partial')).status, 1);
});

test('visual template writes an offline editor and refuses to replace existing files', async (t) => {
  const root = await tempDir(t, 'editor-');
  const out = join(root, 'review.html');
  const result = visual('template', '--out', out);
  assert.equal(result.status, 0, result.stderr);
  const html = await readFile(out, 'utf8');
  assert.match(html, /id="report">\s*null\s*<\/script>/);
  assert.match(html, /在此分段/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link.*href=/);
  assert.equal(visual('template', '--out', out).status, 1);
  assert.equal(await readFile(out, 'utf8'), html);
});

test('standalone manifests work with local screenshots, user-defined checks and no game or trajectory', async (t) => {
  const root = await tempDir(t, 'manifest-');
  const image = 'a.png';
  await writeFile(
    join(root, image),
    Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBgNcbxlEAAAAASUVORK5CYII=', 'base64'),
  );
  const trial = {
    label: '阶段一',
    screenshots: [image],
    checks: ['等待确认', { label: '结果', verdict: '失败', note: '</script><script>alert(1)</script>' }],
  };
  const report = { title: '通用验收', summary: '自定义说明', trials: [trial] };
  for (const ext of ['yaml', 'json']) {
    const path = join(root, 'input.' + ext);
    const out = join(root, 'view-' + ext);
    await writeFile(path, ext === 'yaml' ? stringify(report) : JSON.stringify(report));
    const result = visual('render', path, '--out', out);
    assert.equal(result.status, 0, result.stderr);
    const html = await readFile(join(out, 'index.html'), 'utf8');
    assert.ok(!(await readdir(out)).includes('card.html'));
    assert.doesNotMatch(html, /<script>alert/);
    const view = JSON.parse(/id="report">([\s\S]*?)<\/script>/.exec(html)[1]);
    assert.equal(view.summary, report.summary);
    assert.deepEqual(view.trials[0].checks, [{ label: '等待确认' }, trial.checks[1]]);
    assert.equal(view.trials[0].metrics, undefined);
    assert.deepEqual(await readFile(join(out, view.trials[0].frames[0].file)), await readFile(join(root, image)));
  }
});
test('rejects ambiguous verdicts, invalid timing, missing media and path traversal', async (t) => {
  const root = await tempDir(t, 'invalid-report-');
  const path = join(root, 'review.yml');
  const row = { label: '状态', startMs: 0, endMs: 200 };
  for (const [i, [trials, pattern]] of [
    [[{ ...row, checks: [{ label: 'a', verdict: '默认通过' }] }], /结论/],
    [[{ ...row, checks: ['a'], verdict: '通过' }], /逐项/],
    [[{ ...row, checks: [{ label: 'a', atMs: 200 }] }], /时刻/],
    [[row, row], /重叠/],
    ...[
      [{ atMs: 0, x: 2, y: 0.7 }],
      [{ atMs: 5, x: 0.5 }],
      [{ atMs: 200, text: 'a' }],
      [
        { atMs: 10, text: 'a' },
        { atMs: 5, text: 'b' },
      ],
      [{ atMs: 0, button: 0, x: 0, y: 1 }],
    ].map((cues) => [[{ ...row, cues }], /cues/]),
    [[row], /本地截图/],
    [[{ ...row, screenshots: ['../secret.png'] }], /相对路径/],
    [[{ ...row, screenshots: ['https://example.invalid/test.png'] }], /相对路径/],
  ].entries()) {
    await writeFile(path, stringify({ title: '验收', trials }));
    const result = visual('render', path, '--out', join(root, 'case-' + i));
    assert.equal(result.status, 1);
    assert.match(result.stderr, pattern);
  }
});

test('opt-in review card embeds local media and cues without input history or server metadata', async (t) => {
  const dir = await tempDir(t, 'visual-card-');
  const out = join(dir, 'out');
  const path = join(dir, 'manifest.json');
  const file = 'private.png';
  await writeFile(join(dir, file), Buffer.from('89504e470d0a1a0a', 'hex'));
  const cues = [
    { atMs: 0, x: 0.2, y: 0.6, button: 1 },
    { atMs: 10, text: '</script><script>alert(1)</script>' },
  ];
  await writeFile(
    path,
    JSON.stringify({
      title: '示例',
      trials: [{ label: '初始', screenshots: [file], inputs: ['private key'], server: { response: 'private receipt' }, cues }],
    }),
  );
  const result = spawnSync(process.execPath, [cli, 'visual', 'render', path, '--card', '--out', out], {
    encoding: 'utf8',
    env: { ...process.env, CALCITE_HOME: dir },
  });
  assert.equal(result.status, 0, result.stderr);
  const id = result.stdout.match(/reviewId ([0-9a-f]{64})/)[1];
  const data = JSON.parse(await readFile(join(dir, 'review-cards', id + '.json'), 'utf8'));
  assert.deepEqual(data.trials[0].cues, cues);
  assert.match(data.trials[0].frames[0].file, /^data:image\/png;base64,/);
  assert.doesNotMatch(JSON.stringify(data), /private/);
  for (const name of ['card.html', 'inline.html']) {
    const html = await readFile(join(out, name), 'utf8');
    assert.doesNotMatch(html, /<script>alert/);
    assert.deepEqual(JSON.parse(/id="report">([\s\S]*?)<\/script>/.exec(html)[1]), data);
    if (name === 'inline.html') assert.doesNotMatch(html, /<(?:html|head|body)(?:>| )/i);
  }
});
