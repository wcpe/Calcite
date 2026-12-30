import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFile, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { stringify } from 'yaml';
import { listSkills, readSkill, installSkills } from '../dist/skills.js';
import { parsePlan } from '../scripts/visual/plan.mjs';
import { evidenceMode, validateTrial } from '../scripts/visual/capture.mjs';
import { defaults, summarize, qualityNotice } from '../scripts/visual/quality.mjs';
import { cardParts, sliceTimeline, videoInfo } from '../scripts/visual/media.mjs';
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
  assert.equal(plan.fps, defaults.fps);
  assert.equal(plan.crf, defaults.crf);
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

test('check and record accept Unicode players and apply the same trial validation before any client starts', async (t) => {
  const root = await tempDir(t, 'visual formats ');
  const sample = await readSkill('calcite-visual-acceptance/assets/singleplayer.json');
  const plan = JSON.parse(sample.content);
  plan.player = '验收员_01';
  plan.trials = [{ id: 'invalid', label: 'Too long', steps: [16000] }];
  for (const ext of ['yaml', 'yml', 'json']) {
    const file = join(root, 'test plan.' + ext);
    await writeFile(file, ext === 'json' ? JSON.stringify(plan) : stringify(plan));
    for (const command of ['check', 'record']) {
      const result = visual(command, file);
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /符合 Calcite 规则.*游戏版本或服务器.*原版 1\.20\.1 单人世界/);
      assert.doesNotMatch(result.stderr, /验收员_01/);
      assert.match(result.stderr, /等待时间应为/);
    }
  }
  assert.equal((await readdir(root)).length, 3);
});

test('Unicode compatibility warnings leave successful check output as JSON', async (t) => {
  const windows = process.platform === 'win32';
  if (!windows && ['xdotool', 'Xvfb'].some((tool) => spawnSync('which', [tool]).status !== 0)) return t.skip('X11 tools unavailable');
  const root = await tempDir(t, 'visual-check-');
  const file = join(root, 'plan.json');
  const sample = await readSkill('calcite-visual-acceptance/assets/singleplayer.json');
  const plan = { ...JSON.parse(sample.content), evidence: 'screenshots', out: join(root, 'run') };
  const check = async (options) => {
    await writeFile(file, JSON.stringify({ ...plan, ...options }));
    const result = visual('check', file);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), {
      local: !options.server,
      backend: windows ? 'framebuffer' : 'x11',
      account: windows ? 'microsoft' : 'offline',
      trials: 1,
      evidence: 'screenshots',
      sampling: 'auto',
      modCount: 0,
    });
    return result.stderr;
  };
  assert.match(await check({ player: '测试玩家' }), /原版 1\.20\.1 单人世界.*英文字母、数字或下划线/);
  const remote = await check({ player: '测试玩家', world: undefined, server: 'localhost', windowTitle: 'Window' });
  assert.match(remote, /符合 Calcite 规则.*游戏版本或服务器/);
  assert.doesNotMatch(remote, /单人世界/);
  assert.doesNotMatch(await check({ player: 'Tester_01' }), /符合 Calcite 规则/);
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
    [{ trials: [trial], player: 'AB' }, /离线角色名/],
    [{ trials: [trial], player: '测'.repeat(17) }, /离线角色名/],
    [{ trials: [] }, /至少需要/],
    [{ trials: [trial, trial] }, /重复/],
    [{ trials: [trial], windowSize: [853, 480] }, /windowSize/],
    [{ trials: [trial], minGameFps: 61 }, /minGameFps/],
    [{ trials: [trial], softwareThreads: 0 }, /softwareThreads/],
    [{ trials: [trial], memory: '6' }, /memory/],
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

test('mouse glides allow timed movement and optional emphasis on an open interface', () => {
  const trial = { id: 'hover', label: '悬停', allowScreen: true, settleMs: 300 };
  const step = { move: [0.4, 0.8], moveMs: 400, zoom: 1.85 };
  validateTrial({ ...trial, steps: [step], shotMs: 620 }, new Set());
  for (const invalid of [{ moveMs: -1 }, { moveMs: 5001 }, { moveMs: 0.5 }, { zoom: 0.5 }, { zoom: 3.1 }, { zoom: '2' }, { unknown: true }])
    assert.throws(() => validateTrial({ ...trial, steps: [{ ...step, ...invalid }] }, new Set()), /move|zoom/);
});

test('capture accepts arbitrary checks without pre-filling results or requiring input', () => {
  const t = { id: 'status', label: '状态', steps: [], checks: ['内容完整'], pauseBefore: '确认视图' };
  validateTrial(t, new Set());
  assert.throws(() => validateTrial({ ...t, checks: [{ label: '内容完整', verdict: '通过' }] }, new Set()), /检查项/);
  assert.throws(() => validateTrial({ ...t, pauseBefore: true }, new Set()), /pauseBefore/);
});

test('Unicode readback targets the verified UUID and matches the exact player in server replies', async (t) => {
  const path = join(await tempDir(t, 'visual-player-'), 'server.log');
  const uuid = '12345678-1111-2222-3333-0123456789ab';
  const player = '验收员_01';
  for (const name of ['ab', '测试 玩家', '测试-玩家', '玩家\n甲', '测'.repeat(17), ['Tester']])
    assert.throws(() => serverLog({ path, uuid, player: name }), /角色名称/);
  assert.throws(() => serverLog({ path, player, uuid: '-'.repeat(36) }), /UUID/);
  for (const name of ['三位名', '𠀀'.repeat(16)]) assert.doesNotThrow(() => serverLog({ path, uuid, player: name }));
  await writeFile(path, '');
  const commands = [];
  const log = serverLog({
    path,
    uuid,
    player,
    async sendCommand(command) {
      commands.push(command);
      const result = command.endsWith(' Pos') ? '[1.5d, 64.0d, -2.0d]' : '1b';
      const line = '[Server thread/INFO]: ' + player + ' has the following entity data: ' + result + '\n';
      await appendFile(path, line.replace(player, '另一' + player) + line);
    },
  });
  const row = { id: 'test' };
  await log.beforeTrial(row);
  const result = await log.observe(row);
  assert.deepEqual(commands, ['minecraft:data get entity ' + uuid + ' abilities.flying', 'minecraft:data get entity ' + uuid + ' Pos']);
  assert.equal(result.flying, true);
  assert.deepEqual(result.pos, [1.5, 64, -2]);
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
  const view = JSON.parse(/id="report">([\s\S]*?)<\/script>/.exec(html)[1]);
  for (const { file } of view.trials[0].frames) assert.equal(view.media[file], 'data:image/png;base64,' + png.toString('base64'));
  assert.ok(!files.includes('card.html') && !files.includes('inline.html'));
  assert.equal(evidence.media, undefined);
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
  assert.doesNotMatch(html, /<select\b/);
  for (const key of ['scope', 'speed', 'autoZoom', 'zoomLevel', 'cueZoom', 'download', 'downloadOptions', 'cancelExport'])
    assert.ok(html.includes('<button id="' + key + '"'));
  assert.match(html, /<button id="captions"[^>]*aria-controls="caption"[^>]*aria-pressed="true"/);
  assert.match(html, /<button id="spot"[^>]*aria-controls="focus"[^>]*aria-pressed="true"/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link.*href=/);
  assert.equal(visual('template', '--out', out).status, 1);
  assert.equal(await readFile(out, 'utf8'), html);
});

test('review media labels distinguish screenshots, legacy movies and encoded frame rates', async () => {
  const html = await readFile(new URL('../scripts/visual/review.html', import.meta.url), 'utf8');
  const source = html.slice(html.indexOf('function mediaLabel('), html.indexOf('function updateTitle()'));
  const mediaLabel = runInNewContext(source + '\nmediaLabel');
  assert.equal(mediaLabel(undefined, null), '截图');
  assert.equal(mediaLabel(undefined, 'review.mp4'), '视频');
  assert.equal(mediaLabel({ width: 854, height: 480 }, 'review.mp4'), '854 × 480');
  assert.equal(mediaLabel({ width: 854, height: 480, fps: 29.97 }, 'review.mp4'), '854 × 480 · 29.97 FPS');
});

test('embedded playback retries each local format without changing its download bytes', async () => {
  const html = await readFile(new URL('../scripts/visual/review.html', import.meta.url), 'utf8');
  const code = html.slice(html.indexOf('function* playbackSources('), html.indexOf('function loadPlayback('));
  const sources = runInNewContext(code + '\nplaybackSources', { URL, Blob, atob });
  const mp4 = 'data:video/mp4;base64,YWJj';
  const webm = 'data:video/webm;base64,ZGVm';
  const list = [...sources(mp4, webm)];
  assert.deepEqual([list[1], list[3]], [mp4, webm]);
  for (const [index, type, contents] of [
    [0, 'video/mp4', 'abc'],
    [2, 'video/webm', 'def'],
  ]) {
    const url = list[index];
    try {
      assert.match(url, /^blob:/);
      const response = await fetch(url);
      assert.equal(response.headers.get('content-type'), type);
      assert.equal(await response.text(), contents);
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  assert.deepEqual([...sources('review.mp4')], ['review.mp4']);
  const plain = runInNewContext(code + '\nplaybackSources', { URL: {} });
  assert.deepEqual([...plain(mp4, webm)], [mp4, webm]);
});

test('preview and video export share smooth focus, manual scaling and timed clicks', async () => {
  // 仅运行仓库模板内的纯时间轴函数，不读用户报告或媒体。
  const html = await readFile(new URL('../scripts/visual/review.html', import.meta.url), 'utf8');
  const timeline = html.slice(html.indexOf('const clamp ='), html.indexOf('function buildMotion()'));
  const { motionPlan, cameraAt, cursorAt, pointerAt } = runInNewContext(timeline + '\n({motionPlan,cameraAt,cursorAt,pointerAt})');
  const cues = [
    { atMs: 1000, x: 0.4, y: 0.6, zoom: 1.85 },
    { atMs: 3600, x: 0.6, y: 0.4, button: 1, moveMs: 200 },
  ];
  const trials = [{ startMs: 100, endMs: 5000, cues, checks: [{ atMs: 1200 }] }];
  const marked = motionPlan(trials, 'auto');
  assert.equal(marked.peak.offset, 1200);
  assert.equal(cameraAt(marked, 1100).scale, 1.85);
  assert.equal(cameraAt(marked, 3700).scale, 1.2);
  for (const level of [1.5, 2, 2.5, 3]) {
    const auto = motionPlan(trials, 'auto-' + level + '×');
    const scale = (at) => cameraAt(auto, at).scale;
    assert.equal(scale(400), 1);
    assert.ok(1 < scale(750) && scale(750) < scale(900) && scale(900) < level);
    assert.equal(scale(1100), level);
    assert.ok(level > scale(2400) && scale(2400) > scale(2600) && scale(2600) > 1);
    assert.equal(scale(2850), 1);
    assert.equal(cameraAt(motionPlan(trials, level + '×'), 2850).scale, level);
    assert.equal(scale(3700), level);
  }
  assert.equal(cameraAt(motionPlan(trials, '1×'), 1100).scale, 1);
  assert.equal(pointerAt(marked.points, 3600, 1).x, 0.5);
  const click = (ms) => cursorAt(pointerAt(marked.points, ms, 1), cameraAt(marked, ms), ms);
  assert.equal(click(3699).button, 0);
  assert.equal(click(3700).button, 1);
  assert.equal(click(4420).button, 0);
  assert.equal(cameraAt(marked, 1100).scale, 1.85);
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
      [{ atMs: 10, zoom: 2, text: '缺少焦点坐标' }],
      [{ atMs: 10, zoom: 4, x: 0.3, y: 0.6 }],
      [{ atMs: 10, moveMs: 200, x: 0.3, y: 0.6 }],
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

test('screenshots with --card publish only a full report, even with compact enabled', async (t) => {
  const dir = await tempDir(t, 'visual-images-only-');
  const out = join(dir, 'out');
  const path = join(dir, 'manifest.json');
  await writeFile(join(dir, 'private.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  await writeFile(path, JSON.stringify({ title: '示例', compact: true, trials: [{ label: '初始', screenshots: ['private.png'] }] }));
  const result = spawnSync(process.execPath, [cli, 'visual', 'render', path, '--card', '--out', out], {
    encoding: 'utf8',
    env: { ...process.env, CALCITE_HOME: dir },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /未生成视频卡片/);
  assert.doesNotMatch(result.stdout, /reviewId/);
  assert.deepEqual((await readdir(out)).sort(), ['cards.json', 'evidence.json', 'index.html', 'step-1-1.png']);
  assert.ok(!(await readdir(dir)).includes('review-cards'));
  assert.deepEqual(JSON.parse(await readFile(join(out, 'cards.json'), 'utf8')), { defaultDisplay: 'report', inline: [], host: [] });
  const html = await readFile(join(out, 'index.html'), 'utf8');
  const report = JSON.parse(/id="report">([\s\S]*?)<\/script>/.exec(html)[1]);
  assert.equal(report.compact, false);
  assert.equal(report.video, null);
  assert.equal(report.trials[0].frames.length, 1);
});

test('an MP4 rendered as screenshots cannot leak into a card, and video-only works without an MCP cache', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0 || spawnSync('ffprobe', ['-version']).status !== 0)
    return t.skip('FFmpeg tools unavailable');
  const dir = await tempDir(t, 'visual-override-');
  const file = join(dir, 'manifest.json');
  const video = 'private.mp4';
  const generated = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=30', '-t', '1', '-c:v', 'libx264', '-threads', '2', join(dir, video)],
    { encoding: 'utf8' },
  );
  assert.equal(generated.status, 0, generated.stderr);
  await writeFile(file, JSON.stringify({ title: '示例', video, compact: true, trials: [{ label: '初始' }] }));
  const render = (mode) =>
    spawnSync(process.execPath, [cli, 'visual', 'render', file, '--card', '--evidence', mode, '--out', join(dir, mode)], {
      encoding: 'utf8',
      env: { ...process.env, CALCITE_HOME: dir },
    });
  const images = render('screenshots');
  assert.equal(images.status, 0, images.stderr);
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'screenshots', 'cards.json'), 'utf8')), {
    defaultDisplay: 'report',
    inline: [],
    host: [],
  });
  assert.ok(!(await readdir(dir)).includes('review-cards'));
  assert.deepEqual((await readdir(join(dir, 'screenshots'))).sort(), [
    'cards.json',
    'evidence.json',
    'index.html',
    'step-1-after.png',
    'step-1-before.png',
    'step-1-during.png',
  ]);
  await writeFile(join(dir, 'review-cards'), 'blocked');
  const result = render('video');
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(await readFile(join(dir, 'video', 'cards.json'), 'utf8'));
  assert.equal(manifest.defaultDisplay, 'inline');
  assert.deepEqual(manifest.host, []);
  const inline = await readFile(join(dir, 'video', manifest.inline[0].file), 'utf8');
  assert.match(inline, /data:video\/mp4;base64,/);
  assert.doesNotMatch(inline, /<(?:html|head|body)(?:>| )/i);
});

test('a detached video report plays original media while the inline preview preserves timing and verdicts', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0 || spawnSync('ffprobe', ['-version']).status !== 0)
    return t.skip('FFmpeg tools unavailable');
  const dir = await tempDir(t, 'visual-movie-');
  const out = join(dir, 'report');
  const file = join(dir, 'review.json');
  const video = 'source.mp4';
  const generated = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=20',
      '-t',
      '4',
      '-c:v',
      'libx264',
      '-crf',
      '0',
      '-threads',
      '2',
      join(dir, video),
    ],
    { encoding: 'utf8' },
  );
  assert.equal(generated.status, 0, generated.stderr);
  const checks = [{ label: '结束', atMs: 3900, verdict: '失败' }];
  const cues = [
    { atMs: 0, x: 0.3, y: 0.9 },
    { atMs: 200, x: 0.2, y: 0.4, moveMs: 200, zoom: 1.85 },
    { atMs: 400, x: 0.2, y: 0.4, button: 1 },
    { atMs: 500, text: '</script><script>alert(1)</script>' },
  ];
  const trials = [{ label: '片段', checks, cues, inputs: ['private input'], server: { response: 'private receipt' } }];
  await writeFile(file, JSON.stringify({ title: '回放', video, trials }));
  const rendered = spawnSync(process.execPath, [cli, 'visual', 'render', file, '--out', out, '--evidence', 'both', '--card'], {
    encoding: 'utf8',
    env: { ...process.env, CALCITE_HOME: dir },
    timeout: 60000,
  });
  assert.equal(rendered.status, 0, rendered.stderr);
  const report = async (name) => {
    const html = await readFile(join(out, name), 'utf8');
    assert.doesNotMatch(html, /<script>alert/);
    if (name.startsWith('inline')) assert.ok(Buffer.byteLength(html) < 1_000_000);
    return JSON.parse(/id="report">([\s\S]*?)<\/script>/.exec(html)[1]);
  };
  const full = await report('index.html');
  const card = await report('card.html');
  const manifest = JSON.parse(await readFile(join(out, 'cards.json'), 'utf8'));
  const parts = await Promise.all(manifest.inline.map((item) => report(item.file)));
  const [inline] = parts;
  assert.equal(full.media[full.video], 'data:video/mp4;base64,' + (await readFile(join(out, 'review.mp4'), 'base64')));
  assert.equal(full.trials[0].frames.length, 3);
  for (const { file } of full.trials[0].frames) assert.match(full.media[file], /^data:image\/png;base64,/);
  assert.equal(card.video, full.media[full.video]);
  for (const data of [card, ...parts]) {
    assert.equal(data.stills, undefined);
    assert.equal(data.trials[0].frames, undefined);
    assert.doesNotMatch(JSON.stringify(data), /private input|private receipt|data:image/);
  }
  if (spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout.includes('libvpx-vp9')) {
    assert.equal(full.webm, 'review.webm');
    assert.equal(card.webm, 'data:video/webm;base64,' + (await readFile(join(out, full.webm), 'base64')));
    assert.equal(card.webm, full.media[full.webm]);
  }
  assert.equal(inline.preview, true);
  assert.match(inline.video, /^data:video\/mp4;base64,/);
  assert.equal(
    parts.reduce((sum, part) => sum + part.durationMs, 0),
    4000,
  );
  assert.deepEqual(card.trials[0].checks, checks);
  assert.deepEqual(card.trials[0].cues, cues);
  for (const key of ['checks', 'cues']) {
    const events = parts.flatMap((part, i) =>
      part.trials[0][key].map((event) => ({ ...event, atMs: event.atMs + manifest.inline[i].startMs })),
    );
    assert.deepEqual(events, card.trials[0][key]);
  }
  const preview = join(dir, 'preview.mp4');
  await writeFile(preview, Buffer.from(inline.video.split(',')[1], 'base64'));
  const duration = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=duration', '-of', 'csv=p=0', preview], {
    encoding: 'utf8',
  });
  assert.equal(Number(duration.stdout) * 1000, inline.durationMs);
  const info = videoInfo(preview);
  assert.equal(info.fps, 20);
  assert.equal(info.width, 640);
  assert.deepEqual(inline.videoInfo, info);
  assert.equal(manifest.defaultDisplay, 'inline');
  assert.equal(manifest.host[0].preview, false);
  for (const [entry, data] of [[manifest.host[0], card], ...manifest.inline.map((item, i) => [item, parts[i]])]) {
    assert.deepEqual(entry.formats, data.webm ? ['mp4', 'webm'] : ['mp4']);
  }
  assert.equal(manifest.inline[0].preview, true);
  assert.equal(manifest.inline[0].video.fps, 20);
  assert.equal(manifest.inline[0].file, 'inline.html');
  assert.match(manifest.host[0].reviewId, /^[0-9a-f]{64}$/);
  const cached = await readFile(join(dir, 'review-cards', manifest.host[0].reviewId + '.json'), 'utf8');
  assert.deepEqual(JSON.parse(cached), card);
  const start = join(dir, 'capture.start');
  const oldTrials = join(dir, 'legacy.json');
  await writeFile(start, '1000');
  const history = [
    [0, 0, 0, 0, 0, 0, 0, 1],
    [1000, 0, 0, 0, 0, 0, 0, 1],
  ];
  await writeFile(oldTrials, JSON.stringify({ trials: [{ label: 'legacy', start: new Date(1000).toISOString(), history }] }));
  const imported = visual(
    'import',
    '--video',
    join(dir, video),
    '--start',
    start,
    '--trials',
    oldTrials,
    '--title',
    '旧记录',
    '--out',
    join(dir, 'imported'),
  );
  assert.equal(imported.status, 0, imported.stderr);
});

test('recording distinguishes game samples from encoder cadence', () => {
  assert.deepEqual(defaults, { fps: 30, crf: 18 });
  const low = summarize([undefined, 0, 8, 26], 24);
  assert.equal(low.median, 8);
  assert.match(qualityNotice('动作', low), /游戏帧率偏低/);
  assert.equal(summarize([8, 40], 24).status, 'ok');
  assert.equal(summarize([null, NaN], 24).status, 'unknown');
});

test('a split inside a long step keeps each check and click exactly once', () => {
  const checks = [
    { label: 'early', atMs: 0 },
    { label: 'split', atMs: 2000 },
    { label: 'late', verdict: '失败' },
  ];
  const source = { trials: [{ startMs: 500, endMs: 4500, checks, cues: [{ atMs: 2050, button: 1, moveMs: 150, x: 0.3, y: 0.4 }] }] };
  const a = sliceTimeline(source, 0, 2500),
    b = sliceTimeline(source, 2500, 5000);
  assert.deepEqual(a.trials[0].checks, [checks[0]]);
  assert.equal(a.trials[0].cues.length, 0);
  assert.equal(b.trials[0].cues[0].moveMs, 50);
  assert.equal(b.trials[0].cues[0].atMs, 50);
  assert.deepEqual(b.trials[0].checks, [{ label: 'split', atMs: 0 }, checks[2]]);
  assert.equal(checks[1].atMs, 2000);
});

test('a mouse glide across a card boundary retains the original path and a single click', async () => {
  const html = await readFile(new URL('../scripts/visual/review.html', import.meta.url), 'utf8');
  const source = html.slice(html.indexOf('const clamp ='), html.indexOf('function buildMotion()'));
  const { motionPlan, pointerAt } = runInNewContext(source + '\n({motionPlan,pointerAt})');
  const cues = [
    { atMs: 1500, x: 0, y: 1 },
    { atMs: 2000, text: '移动中' },
    { atMs: 2500, x: 1, y: 0, moveMs: 1000, button: 1, zoom: 1.8 },
  ];
  const run = { trials: [{ startMs: 0, endMs: 4000, checks: [], cues }] };
  const full = motionPlan(run.trials, 'auto');
  const parts = [];
  for (const [from, to] of [
    [0, 1800],
    [1800, 2200],
    [2200, 4000],
  ]) {
    const { trials } = sliceTimeline(run, from, to);
    parts.push(...trials[0].cues);
    const part = motionPlan(trials, 'auto');
    for (const ms of [from, from + 100, to - 100, to - 1]) {
      const actual = pointerAt(part.points, ms - from, 0.6);
      const expected = pointerAt(full.points, ms, 0.6);
      assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y) < 1e-8);
    }
  }
  for (const key of ['button', 'zoom', 'text']) assert.equal(parts.filter((c) => c[key]).length, 1);
});

test('limited cards split at step boundaries without reducing the original frame rate', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0 || spawnSync('ffprobe', ['-version']).status !== 0)
    return t.skip('FFmpeg tools unavailable');
  const dir = await tempDir(t, 'visual-parts-');
  const file = join(dir, 'review.mp4');
  const render = spawnSync(
    'ffmpeg',
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30',
      '-t',
      '12',
      '-c:v',
      'libx264',
      '-threads',
      '2',
      '-crf',
      '18',
      file,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(render.status, 0, render.stderr);
  const source = {
    video: 'review.mp4',
    title: '测试',
    durationMs: 12000,
    trials: Array.from({ length: 4 }, (_, i) => ({
      label: String(i),
      startMs: i * 3000,
      endMs: (i + 1) * 3000,
      checks: [{ label: String(i), atMs: 1400 }],
    })),
  };
  const parts = [];
  const vp9 = spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout.includes('libvpx-vp9');
  const original = videoInfo(file);
  for await (const part of cardParts(dir, source, 510000, undefined, original)) {
    assert.ok(Buffer.byteLength(JSON.stringify(part.result)) < 510000);
    assert.equal(part.result.videoInfo.fps, 30);
    assert.equal(part.result.videoInfo.width, 640);
    if (vp9) {
      assert.match(part.result.webm, /^data:video\/webm;base64,/);
      const webm = join(dir, 'part-' + parts.length + '.webm');
      await writeFile(webm, Buffer.from(part.result.webm.split(',')[1], 'base64'));
      const probe = spawnSync(
        'ffprobe',
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-count_packets',
          '-show_entries',
          'stream=codec_name,width,height,nb_read_packets:format=duration',
          '-of',
          'json',
          webm,
        ],
        { encoding: 'utf8' },
      );
      assert.equal(probe.status, 0, probe.stderr);
      const {
        streams: [stream],
        format,
      } = JSON.parse(probe.stdout);
      assert.equal(stream.codec_name, 'vp9');
      assert.equal(stream.width, part.result.videoInfo.width);
      assert.equal(stream.height, part.result.videoInfo.height);
      assert.equal(Number(stream.nb_read_packets), Math.round((30 * part.result.videoInfo.durationMs) / 1000));
      assert.ok(Math.abs(Number(format.duration) * 1000 - part.result.videoInfo.durationMs) <= 2);
    }
    parts.push(part);
  }
  assert.ok(parts.length > 1);
  if (vp9) assert.equal(new Set(parts.map((p) => p.result.webm)).size, parts.length);
  assert.ok(!(await readdir(dir)).some((name) => name.startsWith('.preview-')));
  const mp4Only = await cardParts(dir, source, 12000000, undefined, original, 0, source.durationMs, false).next();
  assert.equal(mp4Only.value.result.webm, undefined);
  assert.equal(mp4Only.value.result.videoInfo, original);
  assert.deepEqual(
    parts.flatMap((p) => p.result.trials.flatMap((t) => t.checks.map((c) => p.startMs + t.startMs + c.atMs))),
    [1400, 4400, 7400, 10400],
  );
});

test('10 FPS video cards use the last real frame for screenshot requests beyond its timestamp', async (t) => {
  if (spawnSync('ffmpeg', ['-version']).status !== 0 || spawnSync('ffprobe', ['-version']).status !== 0)
    return t.skip('FFmpeg tools unavailable');
  const dir = await tempDir(t, 'visual-tail-');
  const file = join(dir, 'review.json');
  const out = join(dir, 'out');
  const video = 'source.mp4';
  const generated = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=10', '-t', '1', '-c:v', 'libx264', '-threads', '2', join(dir, video)],
    { encoding: 'utf8' },
  );
  assert.equal(generated.status, 0, generated.stderr);
  await writeFile(file, JSON.stringify({ title: '低帧率', video, trials: [{ label: '片尾', shotMs: 999 }] }));
  const result = spawnSync(process.execPath, [cli, 'visual', 'render', file, '--out', out, '--evidence', 'both', '--card'], {
    encoding: 'utf8',
    env: { ...process.env, CALCITE_HOME: dir },
  });
  assert.equal(result.status, 0, result.stderr);
  const { trials } = JSON.parse(await readFile(join(out, 'evidence.json'), 'utf8'));
  const [before, during, after] = trials[0].frames;
  assert.equal(trials[0].shotAtMs, 900);
  assert.equal(before.atMs, 0);
  assert.equal(before.requestedMs, undefined);
  assert.deepEqual([during.requestedMs, after.requestedMs], [999, 940]);
  assert.deepEqual([during.atMs, after.atMs], [900, 900]);
  assert.equal(during.sha256, after.sha256);
  assert.notEqual(before.sha256, after.sha256);
  const expected = join(dir, 'last.png');
  const last = spawnSync('ffmpeg', ['-v', 'error', '-i', join(dir, video), '-vf', 'select=eq(n\\,9)', '-frames:v', '1', expected]);
  assert.equal(last.status, 0);
  assert.deepEqual(await readFile(join(out, after.file)), await readFile(expected));
  const manifest = JSON.parse(await readFile(join(out, 'cards.json'), 'utf8'));
  assert.equal(manifest.inline[0].video.fps, 10);
});

test('split video cards count each explicit check or implicit step verdict once and keep empty parts neutral', async () => {
  const html = await readFile(new URL('../scripts/visual/review.html', import.meta.url), 'utf8');
  const source = html.slice(html.indexOf('function checks('), html.indexOf('const report = JSON.parse('));
  const { checks, state } = runInNewContext(source + '\n({ checks, state })');
  const results = (trials) => trials.flatMap(checks).map((c) => [c.label, c.verdict]);
  const early = { label: '开头', atMs: 0, verdict: '通过' };
  const late = { label: '片尾', atMs: 2900, verdict: '失败' };
  for (const [trial, expected] of [
    [{ checks: [early, late] }, ['通过', '', '失败']],
    [{ checks: [early] }, ['通过', '', '']],
    [{ checks: [late] }, ['', '', '失败']],
    [{ checks: [{ label: '未定位' }] }, ['', '', '待核对']],
    [{ checks: [], verdict: '通过', note: '已核对' }, ['', '', '通过']],
    [{ checks: [] }, ['', '', '待核对']],
  ]) {
    const row = { startMs: 0, endMs: 3000, ...trial };
    const parts = [0, 1000, 2000].map((start) => sliceTimeline({ trials: [row] }, start, start + 1000).trials[0]);
    assert.deepEqual(parts.map(state), expected);
    assert.equal(checks(row).length, trial.checks.length || 1);
    assert.deepEqual(results(parts), results([row]));
  }
});
