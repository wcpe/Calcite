/** 采集同一个测试客户端的画面、输入和状态。窗口与输入由各平台单独核对。 */
import { mkdir, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { performance } from 'node:perf_hooks';
import { defaults, preflight, qualityNotice, summarize } from './quality.mjs';

const check = (ok, msg) => {
  if (!ok) throw new Error(msg);
};
const integer = (x, min, max) => Number.isInteger(x) && x >= min && x <= max;
const clock = () => Math.round(performance.now());

const unit = (n) => Number.isFinite(n) && n >= 0 && n <= 1;
function validate(steps, allowScreen) {
  check(Array.isArray(steps) && steps.length <= 160, '输入序列过长或无效');
  const held = new Set();
  let delay = 0;
  for (const step of steps) {
    if (typeof step === 'number') {
      check(integer(step, 0, 15000), '等待时间应为 0–15000 毫秒');
      delay += step;
      continue;
    }
    if (step && typeof step === 'object') {
      check(
        allowScreen &&
          Object.keys(step).every((k) => ['move', 'moveMs', 'zoom'].includes(k)) &&
          Array.isArray(step.move) &&
          step.move.length === 2 &&
          step.move.every(unit),
        '移动鼠标需要 allowScreen 和 move: [x, y]，坐标范围 0–1',
      );
      check(step.moveMs === undefined || integer(step.moveMs, 0, 5000), 'moveMs 应为 0–5000 毫秒');
      check(step.zoom === undefined || (Number.isFinite(step.zoom) && step.zoom >= 1 && step.zoom <= 3), 'zoom 应为 1–3 倍');
      delay += step.moveMs ?? 1200;
      continue;
    }
    const match = typeof step === 'string' && /^([+-])([a-zA-Z0-9_]+|mouse[1-5])$/.exec(step);
    check(match, '按键写作 +space、-space、+mouse1 等，间隔用数字毫秒');
    const [, sign, name] = match;
    check(sign === '+' ? !held.has(name) : held.has(name), '输入按下与释放不配对');
    if (sign === '+') held.add(name);
    else held.delete(name);
  }
  check(!held.size && delay <= 60000, '存在未释放的按键或单段等待超时');
}

export function validateTrial({ id, label, steps, settleMs = 1600, shotMs, allowScreen = false, checks = [], pauseBefore }, ids) {
  check(typeof id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(id) && !ids.has(id), '场景 ID 缺失、重复或无效');
  check(typeof label === 'string' && label.trim() && integer(settleMs, 100, 30000), '需要场景名称和有效的观察时长');
  check(typeof allowScreen === 'boolean', 'allowScreen 必须是布尔值');
  check(Array.isArray(checks) && checks.every((item) => typeof item === 'string' && item.trim()), '采集计划的 checks 应为检查项名称列表');
  check(pauseBefore === undefined || (typeof pauseBefore === 'string' && pauseBefore.trim()), 'pauseBefore 应为复核提示');
  validate(steps, allowScreen);
  const total = steps.reduce((n, step) => n + (typeof step === 'number' ? step : (step.moveMs ?? 0)), settleMs);
  check(shotMs === undefined || integer(shotMs, 0, total - 1), 'shotMs 必须在本段观察时长内');
  ids.add(id);
}

export function evidenceMode(value = 'both') {
  check(['video', 'screenshots', 'both'].includes(value), 'evidence 仅支持 video、screenshots 或 both');
  return value;
}

export function samplingMode(value = 'auto') {
  check(['auto', 'frame', 'every-frame', 'snapshot'].includes(value), 'sampling 仅支持 auto、frame、every-frame 或 snapshot');
  return value;
}

// Only negotiate before the first input. Never hide a broken sampler or mix clocks mid-trial.
async function openSampler(bot, mode, sampleMs) {
  if (mode !== 'snapshot' && bot.startVisualSampling) {
    try {
      const strict = mode === 'every-frame';
      return { kind: strict ? 'every-frame' : 'frame', ...(await bot.startVisualSampling(sampleMs, strict ? 'every-frame' : 'periodic')) };
    } catch (error) {
      if (mode !== 'auto' || !['unsupported', 'unknown_op'].includes(error.code)) throw error;
    }
  }
  check(mode !== 'frame' && mode !== 'every-frame', '当前 SDK 不支持按帧采样');
  if (bot.visualSnapshot) {
    try {
      return { kind: 'snapshot', initial: await bot.visualSnapshot() };
    } catch (error) {
      if (mode !== 'auto' || error.code !== 'unknown_op') throw error;
    }
  }
  check(mode === 'auto', '当前 SDK 不支持合并快照');
  return { kind: 'legacy' };
}

function sampleState(sample) {
  if (sample.state) return sample.state;
  return {
    ready: true,
    headless: false,
    inGame: sample.inGame,
    loading: sample.loading,
    screen: sample.screen,
    fps: sample.fps,
    player: sample.player,
  };
}

function sampleTime(sample, sampler) {
  if (Number.isFinite(sample.capturedAtUs)) return sampler.timeOriginMs + sample.capturedAtUs / 1000;
  return sample.capturedAt;
}

// The next deadline stays relative to the start of the trial, even after an overrun.
export function nextSample(due, elapsed, period) {
  const missed = Math.max(0, Math.floor((elapsed - due) / period));
  return { due: due + (missed + 1) * period, missed };
}

export async function record(bot, config, scenario) {
  const {
    dir,
    title,
    subtitle = '',
    player,
    target: window,
    fps = defaults.fps,
    crf = defaults.crf,
    minGameFps,
    sampleMs = 40,
    mode,
    observe,
    metadata = {},
  } = config;
  const evidence = evidenceMode(config.evidence);
  const sampling = samplingMode(config.sampling);
  const video = evidence !== 'screenshots';
  check(player && title && window, '需要指定玩家、片名和已核实的游戏窗口');
  check(integer(fps, 5, 60) && integer(sampleMs, 15, 1000), '录制帧率或采样间隔无效');
  check(integer(crf, 0, 51) && (minGameFps === undefined || integer(minGameFps, 1, 120)), '录制质量参数无效');
  let interrupted = false,
    recording = false,
    running = false;
  const interrupt = () => {
    interrupted = true;
  };
  const ensureLive = () => check(!interrupted && (!recording || bot.recording()), '录制被中断');
  async function focused() {
    ensureLive();
    await window.focused();
  }
  // 保存窗口内的相对坐标，避免把桌面位置带入验收材料。
  async function pointer(box) {
    const point = await window.pointer(box);
    const x = point.x / (box.width - 1),
      y = point.y / (box.height - 1);
    check(unit(x) && unit(y), '鼠标不在指定窗口内');
    return { x: +x.toFixed(5), y: +y.toFixed(5) };
  }
  // 使用经过的真实时间插值，避免进程启动、焦点校验等耗时逐帧累积。
  async function glide(step, box, screen, signal, startMs, cues) {
    const from = await pointer(box);
    const [x, y] = step.move;
    const dx = x - from.x,
      dy = y - from.y;
    const distance = Math.hypot(dx, (dy * box.height) / box.width);
    const duration = step.moveMs ?? Math.min(1200, Math.max(110, Math.round(distance * 1650)));
    const begin = ms();
    cues.push({ atMs: begin - startMs, ...from });
    for (;;) {
      if (signal.aborted) return;
      await focused();
      if (signal.aborted) return;
      const ratio = duration ? Math.min(1, (ms() - begin) / duration) : 1;
      await window.move(Math.round((from.x + dx * ratio) * (box.width - 1)), Math.round((from.y + dy * ratio) * (box.height - 1)), screen);
      if (ratio === 1) break;
      const wait = Math.min(12, begin + duration - ms());
      if (wait > 0) await sleep(wait, undefined, { signal });
    }
    const atMs = ms() - startMs;
    await focused();
    check((await state(true)).screen === screen, '移动中界面变化，停止操作');
    const point = await pointer(await window.geometry());
    check(Math.abs(point.x - x) * box.width <= 1 && Math.abs(point.y - y) * box.height <= 1, '鼠标未到达目标位置');
    cues.push({ atMs, ...point, moveMs: atMs - (begin - startMs), zoom: step.zoom });
  }
  let dimension;
  function validateState(s, allowScreen) {
    ensureLive();
    const p = s.player;
    check(p?.name === player && !s.loading && s.inGame !== false && s.screen !== 'DisconnectedScreen', '玩家已变更、断线或正在加载');
    check(!mode || mode === p.gameMode, '游戏模式不匹配');
    check(!s.screen || allowScreen, '有界面遮挡，停止发送按键');
    dimension ??= p.dimension;
    check(dimension === p.dimension, '测试过程中发生跨世界切换');
    return s;
  }
  async function state(allowScreen) {
    ensureLive();
    return validateState(await bot.state(), allowScreen);
  }

  await focused();
  await state(!!config.allowScreen);
  const target = minGameFps ?? Math.ceil(fps * 0.8);
  let quality;
  if (video) {
    const gpu = bot.status().gpu;
    const { initial, current } = await preflight(
      async () => {
        await focused();
        return state(!!config.allowScreen);
      },
      target,
      window.resize,
    );
    quality = { backend: gpu?.backend, renderer: gpu?.renderer, initial, preflight: current };
    console.log('录制前检查', JSON.stringify(quality));
    const warning = qualityNotice('录制前', current);
    if (warning) {
      check(minGameFps === undefined, warning);
      console.warn(warning);
    }
  }
  await mkdir(dir, { recursive: false });
  const journal = {
    title,
    subtitle,
    summary: config.summary,
    metadata,
    evidence,
    captureFps: video ? fps : undefined,
    sampleMs,
    crf: video ? crf : undefined,
    quality,
    cursor: video ? window.videoOptions.cursor : undefined,
    trials: [],
    gaps: [],
    incomplete: true,
  };
  const save = async () => {
    await writeFile(join(dir, 'run.part'), JSON.stringify(journal, null, 2));
    await rename(join(dir, 'run.part'), join(dir, 'run.json'));
  };
  await save();
  const held = new Set();
  const send = async (down, name, screen) => {
    if (down) held.add(name);
    await window.send(down, name, screen);
    if (!down) held.delete(name);
  };
  const release = async () => {
    for (const key of [...held].reverse()) await send(false, key).catch(() => {});
    check(!held.size, '有按键未能释放，请关闭本次专用客户端');
  };
  let origin, startedAt;
  const ms = () => clock() - origin;
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);

  async function gap(label, fn) {
    check(!running, '按顺序执行场景和复位');
    running = true;
    const startMs = ms();
    try {
      ensureLive();
      await fn();
      await focused();
      journal.gaps.push({ label, startMs, endMs: ms() });
      await save();
    } finally {
      running = false;
    }
  }
  async function trial({ id, label, steps, settleMs = 1600, detail = '', checks = [], allowScreen = false, shotMs }) {
    check(!running, '场景须串行执行');
    validateTrial({ id, label, steps, settleMs, shotMs, allowScreen, checks }, new Set(journal.trials.map((t) => t.id)));
    running = true;
    let session;
    const history = [],
      events = [],
      cues = [],
      images = [];
    // 仅截图模式直接读游戏帧缓冲。录屏时从原片取帧，避免截图请求延迟输入采样。
    const snap = async (phase) => {
      await focused();
      const requestedMs = ms();
      const { png } = await bot.screenshot({ keep: false });
      const receivedMs = ms();
      await focused();
      check(png?.length && png.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')), '客户端未返回 PNG');
      await writeFile(join(dir, id + '-' + phase + '.png'), png, { flag: 'wx' });
      images.push({ phase, requestedMs, receivedMs });
    };
    try {
      await focused();
      if (!video) {
        await state(allowScreen);
        await snap('before');
      }
      if (config.beforeTrial) await config.beforeTrial({ id });
      ensureLive();
      const sampler = await openSampler(bot, sampling, sampleMs);
      session = sampler.session;
      if (sampling === 'every-frame') check(sampler.mode === 'every-frame', '探针未启用严格逐帧采样');
      if (session) window.validateWindow?.(sampler.window);
      const checked = (sample) => {
        const capturedAt = sampleTime(sample, sampler);
        check(Number.isFinite(capturedAt), '探针采样时间无效');
        if (sample.window) window.validateWindow?.(sample.window);
        return { capturedAt, state: validateState(sampleState(sample), allowScreen) };
      };
      const initial = sampler.initial ? checked(sampler.initial) : undefined;
      const before = initial?.state ?? (await state(allowScreen));
      const startMs = initial ? Math.round(initial.capturedAt - startedAt) : ms();
      check(startMs >= 0, '采样时间早于录制起点');
      const screens = [];
      const rates = [];
      let missed = 0;
      let lastRate = -Infinity;
      const append = ({ player: p, screen, fps: gameFps }, elapsed) => {
        check(!history.length || elapsed > history.at(-1)[0], '采样时间重复或倒退');
        if (video && elapsed - lastRate >= 500) {
          rates.push(gameFps);
          lastRate = elapsed;
        }
        const current = screen ?? null;
        if (!screens.length || screens.at(-1)[1] !== current) screens.push([elapsed, current]);
        const values = [p.x, p.y, p.z, p.vx, p.vy, p.vz];
        check(values.every(Number.isFinite) && typeof p.onGround === 'boolean', '缺少客户端位置、速度或着地读数');
        history.push([elapsed, ...values.map((n) => +n.toFixed(5)), Number(p.onGround)]);
      };
      append(before, 0);
      const consume = (sample) => {
        const current = checked(sample);
        // Subtract relative microseconds before converting to ms. Two real frames may round to the same millisecond.
        const elapsed = sampler.session
          ? (sample.capturedAtUs - sampler.initial.capturedAtUs) / 1000
          : current.capturedAt - initial.capturedAt;
        append(current.state, elapsed);
      };
      const consumeBatch = (batch) => {
        for (const sample of batch.samples) consume(sample);
        missed += batch.missed;
      };
      const cancel = new AbortController();
      let inputMs, inputError;
      const act = (async () => {
        let targetScreen = before.screen;
        for (const step of steps) {
          if (cancel.signal.aborted) return;
          ensureLive();
          if (typeof step === 'number') await sleep(step, undefined, { signal: cancel.signal });
          else if (typeof step === 'object') {
            await focused();
            targetScreen = (await state(allowScreen)).screen;
            check(targetScreen, '界面已关闭，停止移动鼠标');
            await glide(step, await window.geometry(), targetScreen, cancel.signal, startMs, cues);
          } else {
            let click, screen;
            const down = step[0] === '+';
            if (down) {
              await focused();
              screen = (await state(allowScreen)).screen;
            }
            if (/^\+mouse[1-5]$/.test(step)) {
              if (targetScreen) check(screen === targetScreen, '目标界面变化，停止点击');
              // 游戏内鼠标锁在准星，窗口坐标不能表示武器命中点。只在有界面时画光标。
              const button = Number(step.at(-1));
              click = screen
                ? { ...(await pointer(await window.geometry())), button }
                : { text: ['左键', '中键', '右键', '滚轮上', '滚轮下'][button - 1] };
            }
            if (down) await focused();
            if (cancel.signal.aborted) return;
            const atMs = ms() - startMs;
            await send(down, step.slice(1), screen);
            if (click) cues.push({ atMs, ...click });
            events.push([ms() - startMs, step]);
          }
        }
        inputMs = ms() - startMs;
      })().catch((e) => {
        inputError = e;
      });
      try {
        // Windows validates each buffered window. X11 must still check OS focus on every poll.
        const period = session && window.validateWindow ? Math.min(80, sampleMs * 2) : sampleMs;
        let due = period;
        do {
          const elapsed = ms() - startMs;
          const wait =
            session && inputMs !== undefined ? Math.min(due - elapsed, Math.max(15, inputMs + settleMs - elapsed)) : due - elapsed;
          await sleep(Math.max(0, wait));
          if (inputError) throw inputError;
          ensureLive();
          if (!window.validateWindow || sampler.kind === 'legacy') await focused();
          if (session) {
            consumeBatch(await bot.drainVisualSampling(session));
            check(ms() - startMs - history.at(-1)[0] < Math.max(2000, sampleMs * 3), '游戏帧采样超时');
          } else if (sampler.initial) {
            consume(await bot.visualSnapshot());
          } else {
            append(await state(allowScreen), ms() - startMs);
          }
          if (!video && images.length === 1 && shotMs !== undefined && ms() - startMs >= shotMs) await snap('during');
          const next = nextSample(due, ms() - startMs, period);
          if (!session) missed += next.missed;
          due = next.due;
        } while (inputMs === undefined || history.at(-1)[0] < inputMs + settleMs);
        if (session) {
          const tail = await bot.stopVisualSampling(session);
          session = undefined;
          consumeBatch(tail);
        }
      } finally {
        cancel.abort();
        await act;
        await release();
      }
      const endMs = Math.max(ms(), startMs + Math.ceil(history.at(-1)[0]));
      if (!video) {
        check(shotMs === undefined || images.length === 2, '目标截图时间超出本段观察窗口');
        await snap('after');
        await state(allowScreen);
      }
      const row = {
        id,
        label,
        startMs,
        endMs,
        detail,
        checks,
        shotMs,
        inputMs,
        settleMs,
        images,
        inputs: steps,
        events,
        cues,
        screens,
        history,
        sampling: { mode: sampler.kind, missed },
        fps: before.fps,
        gameFps: video ? summarize(rates, target) : undefined,
        mode: before.player.gameMode,
        yaw: before.player.yaw,
        pitch: before.player.pitch,
      };
      journal.trials.push(row);
      if (video) {
        const warning = qualityNotice(label + ' · ', row.gameFps);
        if (warning) console.warn(warning);
      }
      await save();
      if (observe) {
        row.server = await observe({ id, start: journal.startedAt, startMs, endMs: row.endMs });
        await save();
      }
      return row;
    } finally {
      running = false;
      if (session) await bot.stopVisualSampling(session).catch((error) => console.warn('清理采样会话', error.message));
    }
  }
  let ok = false;
  try {
    if (video) {
      const status = await bot.startRecording({
        ...window.videoOptions,
        output: join(dir, 'raw.mp4'),
        fps,
        crf,
        preset: quality.backend === 'software' ? 'ultrafast' : undefined,
      });
      recording = true;
      startedAt = await window.videoStart(status);
      journal.startedAt = new Date(startedAt).toISOString();
      origin = clock() - (Date.now() - startedAt);
    } else {
      origin = clock();
      startedAt = Date.now();
      journal.startedAt = new Date(startedAt).toISOString();
    }
    await sleep(350);
    await scenario({ trial, gap });
    check(!running && journal.trials.length, '场景未完成或未采集到输入');
    await sleep(400);
    ensureLive();
    ok = true;
  } finally {
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
    try {
      await release();
    } finally {
      if (recording) {
        const { durationMs, width, height, frames, fps, bytes, backend, encoder } = await bot.stopRecording();
        journal.video = { durationMs, width, height, frames, fps, bytes, backend, encoder };
        check(fps === journal.captureFps, '成片帧率与采集计划不符，请检查 FFmpeg');
        check(frames > 0 && durationMs >= (journal.trials.at(-1)?.endMs ?? 0), '原片缺少可核实的帧或未覆盖最后一个场景');
      }
    }
    journal.incomplete = !ok;
    await save();
  }
  return journal;
}
