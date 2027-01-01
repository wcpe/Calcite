import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { which } from '../dist/display.js';
import { Client } from '../dist/client.js';
import { GameRun } from '../dist/game-run.js';
import { nextSample, record, samplingMode } from '../scripts/visual/capture.mjs';
import { windowsOptions, windowsTarget } from '../scripts/visual/windows.mjs';
import { tempDir } from './helpers.mjs';

const player = 'Tester';
const plan = { player, windowSize: [854, 480], trials: [{ steps: ['+space', 150, '-space'] }] };
const info = { id: 'abcd', width: 854, height: 480, framebufferWidth: 1708, framebufferHeight: 960, title: 'Local', x: 0, y: 0 };

test('visual sampling SDK uses separate snapshot, start, drain and stop requests', async () => {
  const calls = [];
  const sample = {
    capturedAtUs: 0,
    frameIndex: 1,
    screen: null,
    loading: false,
    inGame: true,
    player: { name: player, x: 1, y: 2, z: 3, vx: 0, vy: 0, vz: 0, onGround: true, gameMode: 'survival', dimension: 'overworld' },
  };
  const client = Object.create(Client.prototype);
  client.requireProbe = () => ({
    request: async (...args) => {
      calls.push(args);
      if (args[0] === 'visual.snapshot')
        return {
          capturedAt: Date.now(),
          frameIndex: 1,
          window: info,
          state: { ready: true, headless: false, inGame: true, player: sample.player },
        };
      if (args[0] === 'visual.sampling.start')
        return { session: 'owner', mode: 'periodic', timeOriginMs: Date.now(), window: info, initial: sample };
      return { samples: [], missed: 0 };
    },
  });
  await client.visualSnapshot();
  await client.startVisualSampling();
  await client.drainVisualSampling('owner');
  await client.stopVisualSampling('owner');
  assert.deepEqual(calls, [
    ['visual.snapshot'],
    ['visual.sampling.start', { sampleMs: 40, everyFrame: false }],
    ['visual.sampling.drain', { session: 'owner' }],
    ['visual.sampling.stop', { session: 'owner' }],
  ]);
});

function samplingClient() {
  const client = new Client({ name: 'SampleTest', version: '1.20.1', reconnect: false });
  let id = 0,
    active,
    polls = 0;
  const playing = { inGame: true, loading: false, screen: null, player: { name: player } };
  const probe = {
    connected: true,
    samples: [],
    async request(op, args) {
      if (op === 'state') {
        polls++;
        return { ...playing, ready: true, headless: false };
      }
      if (op === 'visual.sampling.start') {
        active = String(++id);
        return { session: active, initial: { ...playing, capturedAtUs: 0, frameIndex: 0 } };
      }
      if (args.session !== active) throw Object.assign(Error('expired'), { code: 'sampling_stopped' });
      if (op === 'visual.sampling.stop') active = undefined;
      return { samples: probe.samples.splice(0), missed: 0 };
    },
  };
  const run = new GameRun(probe, '', null);
  client.current = run;
  client.phaseValue = 'in_game';
  return { client, run, probe, expire: () => (active = undefined), polls: () => polls };
}

test('only the owning sampler can pause polling and expiration cannot strand it', async () => {
  const { client, run, expire, polls } = samplingClient();
  const first = await client.startVisualSampling();
  expire();
  await assert.rejects(client.drainVisualSampling(first.session), /expired/);
  await client.poll(run);
  assert.equal(polls(), 1);
  const second = await client.startVisualSampling();
  await assert.rejects(client.stopVisualSampling(first.session), /expired/);
  await client.poll(run);
  assert.equal(polls(), 1);
  await client.stopVisualSampling(second.session);
  await client.poll(run);
  assert.equal(polls(), 2);
});

test('a stalled sampler resumes health checks even without another SDK call', async () => {
  const { client, run, polls } = samplingClient();
  const { session } = await client.startVisualSampling();
  await client.poll(run);
  assert.equal(polls(), 0);
  await new Promise((resolve) => setTimeout(resolve, 1050));
  await client.drainVisualSampling(session);
  await client.poll(run);
  assert.equal(polls(), 1);
  await client.stopVisualSampling(session);
});

test('sampling a disconnect drives the client lifecycle and reconnect path once', async () => {
  const { client, probe } = samplingClient();
  let reconnects = 0;
  client.maybeReconnect = async () => reconnects++;
  const { session } = await client.startVisualSampling();
  const disconnected = { inGame: false, screen: 'DisconnectedScreen', disconnectReason: 'test', capturedAtUs: 5000, frameIndex: 1 };
  probe.samples.push(disconnected, { ...disconnected, screen: 'TitleScreen', capturedAtUs: 6000, frameIndex: 2 });
  await client.drainVisualSampling(session);
  assert.equal(client.phase, 'disconnected');
  assert.equal(client.status().lastError, 'Disconnected: test');
  probe.samples.push({ ...disconnected, capturedAtUs: 7000, frameIndex: 2 });
  await client.stopVisualSampling(session);
  assert.equal(reconnects, 1);
});

test('visual sampling skips missed deadlines without accumulating drift', () => {
  assert.equal(samplingMode(), 'auto');
  assert.equal(samplingMode('every-frame'), 'every-frame');
  assert.throws(() => samplingMode('bogus'), /sampling/);
  assert.deepEqual(nextSample(40, 72, 40), { due: 80, missed: 0 });
  assert.deepEqual(nextSample(80, 160, 40), { due: 200, missed: 2 });
  assert.deepEqual(nextSample(200, 347, 40), { due: 360, missed: 3 });
});
function fixture() {
  const current = { ...info };
  const inputs = [];
  const bot = {
    status: () => ({ background: true, probeConnected: true, headless: false }),
    visualWindow: async () => ({ ...current }),
    visualInput: async (event) => {
      inputs.push(event);
      if (event.kind === 'move') Object.assign(current, { x: event.x, y: event.y });
    },
    state: async () => ({
      screen: 'InventoryScreen',
      player: { name: player, dimension: 'overworld', x: 1, y: 2, z: 3, vx: 0, vy: 0, vz: 0, onGround: true },
    }),
    screenshot: async () => ({ png: Buffer.from('89504e470d0a1a0a', 'hex') }),
  };
  return { bot, current, inputs };
}

async function samplingTrial(t, bot, sampling, steps = []) {
  const dir = join(await tempDir(t, 'visual-sampling-'), 'out');
  const target = await windowsTarget(bot, plan);
  const options = { player, title: 'Sampling', dir, target, allowScreen: true, evidence: 'screenshots', sampling };
  const run = await record(bot, options, ({ trial }) => trial({ id: 'test', label: 'Test', allowScreen: true, steps, settleMs: 100 }));
  return run.trials[0];
}

test('frame sampling uses probe timestamps and validates the final stop batch', async (t) => {
  const { bot } = fixture();
  const state = await bot.state();
  const sample = (elapsed) => ({
    capturedAtUs: elapsed * 1000,
    frameIndex: elapsed / 40 + 1,
    screen: state.screen,
    loading: false,
    inGame: true,
    player: state.player,
  });
  let start;
  bot.startVisualSampling = async (period) => {
    assert.equal(period, 40);
    start = Date.now();
    return { session: 'test', mode: 'periodic', timeOriginMs: start, window: info, initial: sample(0) };
  };
  bot.drainVisualSampling = async (id) => {
    assert.equal(id, 'test');
    return { samples: [sample(42), sample(125)], missed: 1 };
  };
  bot.stopVisualSampling = async (id) => {
    assert.equal(id, 'test');
    return { samples: [sample(161)], missed: 0 };
  };
  const row = await samplingTrial(t, bot, 'auto');
  assert.deepEqual(
    row.history.map((s) => s[0]),
    [0, 42, 125, 161],
  );
  assert.deepEqual(row.sampling, { mode: 'frame', missed: 1 });
  bot.stopVisualSampling = async () => ({ samples: [{ ...sample(161), window: { ...info, id: 'other' } }], missed: 0 });
  await assert.rejects(samplingTrial(t, bot, 'frame'), /窗口/);
});

test('every-frame keeps sub-millisecond samples across batches and rejects backwards time', async (t) => {
  const { bot } = fixture();
  const state = await bot.state();
  const sample = (frameIndex, capturedAtUs) => ({ ...state, inGame: true, frameIndex, capturedAtUs });
  bot.startVisualSampling = async () => ({
    session: 'strict',
    mode: 'every-frame',
    window: info,
    timeOriginMs: Date.now(),
    initial: sample(1, 0),
  });
  // Leave room for the input task to finish before the 100 ms settling interval.
  bot.drainVisualSampling = async () => ({ samples: [sample(2, 380), sample(3, 250125)], missed: 0 });
  bot.stopVisualSampling = async () => ({ samples: [sample(4, 250126)], missed: 0 });
  const row = await samplingTrial(t, bot, 'every-frame');
  assert.deepEqual(
    row.history.map((r) => r[0]),
    [0, 0.38, 250.125, 250.126],
  );
  assert.ok(Number.isSafeInteger(row.endMs));
  bot.stopVisualSampling = async () => ({ samples: [sample(4, 250124)], missed: 0 });
  await assert.rejects(samplingTrial(t, bot, 'every-frame'), /倒退/);
});

test('auto only falls back on unavailable operations before starting a trial', async (t) => {
  const { bot } = fixture();
  let attempts = 0;
  bot.startVisualSampling = async () => {
    attempts++;
    throw Object.assign(Error('missing hook'), { code: 'unsupported' });
  };
  bot.visualSnapshot = async () => ({ window: info, state: await bot.state(), capturedAt: Date.now() });
  assert.equal((await samplingTrial(t, bot, 'auto')).sampling.mode, 'snapshot');
  assert.equal((await samplingTrial(t, bot, 'snapshot')).sampling.mode, 'snapshot');
  assert.equal(attempts, 1);
  await assert.rejects(samplingTrial(t, bot, 'frame'), /missing hook/);
  bot.startVisualSampling = async () => {
    throw Object.assign(Error('busy'), { code: 'sampling_active' });
  };
  await assert.rejects(samplingTrial(t, bot, 'auto'), /busy/);
});

test('invalid buffered data aborts input, releases the key and stops the owning session', async (t) => {
  const { bot, inputs } = fixture();
  const valid = { window: info, state: await bot.state() };
  let stops = 0;
  let at;
  const compact = (state, elapsed) => ({
    capturedAtUs: elapsed * 1000,
    frameIndex: elapsed / 40 + 1,
    screen: state.screen,
    loading: state.loading ?? false,
    inGame: state.inGame ?? true,
    player: state.player,
  });
  bot.startVisualSampling = async () => {
    at = Date.now();
    return { session: 'my-session', mode: 'periodic', timeOriginMs: at, window: info, initial: compact(valid.state, 0) };
  };
  bot.stopVisualSampling = async (session) => {
    assert.equal(session, 'my-session');
    stops++;
    return { samples: [], missed: 0 };
  };
  bot.drainVisualSampling = async () => ({
    samples: [compact(valid.state, 40), compact({ ...valid.state, loading: true }, 80), compact(valid.state, 120)],
    missed: 0,
  });
  await assert.rejects(samplingTrial(t, bot, 'auto', ['+w', 900, '-w']), /加载/);
  assert.equal(stops, 1);
  assert.deepEqual(
    inputs.map((i) => i.down),
    [true, false],
  );
  bot.drainVisualSampling = async () => {
    throw Error('buffer overflow');
  };
  await assert.rejects(samplingTrial(t, bot, 'auto'), /overflow/);
  assert.equal(stops, 2);
  bot.startVisualSampling = async () => ({
    session: 'my-session',
    timeOriginMs: Date.now(),
    window: { ...info, framebufferWidth: 0 },
    initial: compact(valid.state, 0),
  });
  await assert.rejects(samplingTrial(t, bot, 'auto'), /尺寸/);
  assert.equal(stops, 3);
});

test('every-frame rejects mismatched windows or a downgraded session before sending any input', async (t) => {
  const { bot, inputs } = fixture();
  const initial = { ...(await bot.state()), capturedAtUs: 0, frameIndex: 1, inGame: true };
  let stops = 0;
  bot.stopVisualSampling = async (session) => {
    assert.equal(session, 'strict');
    stops++;
    return { samples: [], missed: 0 };
  };
  bot.drainVisualSampling = async () => assert.fail('invalid session must not be used');
  for (const [mode, window, message] of [
    ['every-frame', { ...info, id: 'changed' }, /窗口/],
    ['every-frame', { ...info, framebufferHeight: 480 }, /尺寸/],
    ['periodic', info, /逐帧/],
  ]) {
    bot.startVisualSampling = async (period, requested) => {
      assert.equal(requested, 'every-frame');
      return { session: 'strict', mode, timeOriginMs: Date.now(), window, initial };
    };
    await assert.rejects(samplingTrial(t, bot, 'every-frame', ['+w', 120, '-w']), message);
  }
  assert.equal(stops, 3);
  assert.deepEqual(inputs, []);
});

test('Windows requires an explicit offline render choice and rejects invalid plan keys before launch', () => {
  const options = windowsOptions(plan);
  assert.deepEqual(options.account, { type: 'microsoft', name: player });
  assert.equal(options.background, true);
  assert.equal(options.offlineRender, false);
  assert.deepEqual(options.gameArgs, ['--width', '854', '--height', '480']);
  assert.deepEqual(windowsOptions({ ...plan, offlineRender: true }).account, { type: 'offline', username: player });
  for (const change of [
    { cursor: true },
    { offlineRender: 'true' },
    { windowTitle: '' },
    { trials: [{ steps: ['+Unknown', '-Unknown'] }] },
    { trials: [{ steps: ['+Shift_L', '+leftShift', '-Shift_L', '-leftShift'] }] },
  ])
    assert.throws(() => windowsOptions({ ...plan, ...change }));
});

test('Windows pins the game window, dimensions and framebuffer without requiring desktop focus', async () => {
  const { bot, current } = fixture();
  await assert.rejects(windowsTarget(bot, { ...plan, windowTitle: 'Other' }), /标题/);
  await assert.rejects(windowsTarget(bot, { ...plan, windowSize: [960, 540] }), /尺寸/);
  await assert.rejects(windowsTarget({ ...bot, status: () => ({ headless: true }) }, plan), /渲染/);
  const target = await windowsTarget(bot, plan);
  await target.verify();
  assert.deepEqual(target.videoOptions, { backend: 'framebuffer', clock: 'realtime', cursor: false });
  const status = { ...info, windowWidth: 854, windowHeight: 480, backend: 'framebuffer', region: { fullScreen: false } };
  bot.firstFramebufferFrame = async () => 123456;
  assert.equal(await target.videoStart(status), 123456);
  for (const change of [{ backend: 'x11grab' }, { region: { fullScreen: true } }, { framebufferWidth: 854 }])
    await assert.rejects(target.videoStart({ ...status, ...change }), /帧缓冲/);
  for (const change of [{ id: 'other' }, { title: 'other' }, { width: 900 }, { framebufferHeight: 480 }]) {
    Object.assign(current, info, change);
    await assert.rejects(target.verify(), /窗口/);
  }
});

test('Windows screenshot capture uses logical pointer positions, paired game events and no FFmpeg', async (t) => {
  const dir = join(await tempDir(t, 'windows-capture-'), 'out');
  const { bot, inputs } = fixture();
  const target = await windowsTarget(bot, plan);
  const options = { player, title: 'GUI', dir, target, allowScreen: true, evidence: 'screenshots', sampleMs: 15 };
  const steps = ['+Shift_L', { move: [1, 1], moveMs: 0 }, '+mouse3', '-mouse3', '-Shift_L', '+1', '-1'];
  const journal = await record(bot, options, ({ trial }) =>
    trial({ id: 'click', label: 'Click', allowScreen: true, steps, settleMs: 150, shotMs: 40 }),
  );
  assert.equal(journal.incomplete, false);
  assert.deepEqual(
    journal.trials[0].images.map(({ phase }) => phase),
    ['before', 'during', 'after'],
  );
  assert.deepEqual(journal.trials[0].cues.at(-1).button, 3);
  assert.equal(inputs.length, 7);
  assert.ok(inputs.every((i) => i.id === info.id));
  assert.deepEqual(inputs[1], { id: info.id, width: 854, height: 480, screen: 'InventoryScreen', kind: 'move', x: 853, y: 479 });
  assert.deepEqual(
    inputs.map((i) => i.mods),
    [1, undefined, 1, 1, 0, 0, 0],
  );
  assert.equal(inputs[5].code, 49);
  assert.equal(inputs[5].screen, 'InventoryScreen');
  assert.ok(!(await readdir(dir)).includes('raw.mp4'));
});

test('window changes interrupt capture and release held input to the original instance', async (t) => {
  const dir = join(await tempDir(t, 'windows-abort-'), 'out');
  const { bot, current, inputs } = fixture();
  const target = await windowsTarget(bot, plan);
  bot.visualInput = async (event) => {
    inputs.push(event);
    current.width = 960;
  };
  const options = { player, title: 'Abort', dir, target, allowScreen: true, evidence: 'screenshots', sampleMs: 15 };
  await assert.rejects(
    record(bot, options, ({ trial }) => trial({ id: 'hold', label: 'Hold', allowScreen: true, steps: ['+w', 900, '-w'] })),
    /尺寸/,
  );
  assert.deepEqual(
    inputs.map((i) => [i.id, i.code, i.down]),
    [
      ['abcd', 87, true],
      ['abcd', 87, false],
    ],
  );
  assert.equal(JSON.parse(await readFile(join(dir, 'run.json'), 'utf8')).incomplete, true);
});

test(
  'Windows CLI preflight needs no X11 or video tools for screenshots and finds executable suffixes',
  { skip: process.platform !== 'win32' },
  async (t) => {
    const cwd = await tempDir(t, 'windows-visual-check-');
    await writeFile(join(cwd, 'ffmpeg.exe'), '');
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = cwd;
      assert.equal(which('ffmpeg'), join(cwd, 'ffmpeg.exe'));
      assert.equal(which('ffprobe'), null);
    } finally {
      process.env.PATH = oldPath;
    }
    const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
    const source = await readFile(new URL('../skills/calcite-visual-acceptance/assets/singleplayer.json', import.meta.url), 'utf8');
    const sample = { ...JSON.parse(source), evidence: 'screenshots' };
    await writeFile(join(cwd, 'plan.json'), JSON.stringify(sample));
    const result = spawnSync(process.execPath, [cli, 'visual', 'check', 'plan.json'], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, PATH: '' },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).backend, 'framebuffer');
    assert.deepEqual((await readdir(cwd)).sort(), ['ffmpeg.exe', 'plan.json']);
  },
);
