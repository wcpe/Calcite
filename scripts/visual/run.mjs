#!/usr/bin/env node
/** 离线预检或启动一次有人监督的验收。由操作者核实目标、读回状态和复位。 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isOfflineUsername } from '../../dist/types.js';
import { evidenceMode, record, validateTrial } from './capture.mjs';
import { parsePlan } from './plan.mjs';
import { serverLog } from './server-log.mjs';
import { defaults } from './quality.mjs';

async function sha(file) {
  const hash = createHash('sha256');
  for await (const data of createReadStream(file)) hash.update(data);
  return hash.digest('hex');
}

async function main() {
  const [, , flag, file] = process.argv;
  if (!['--check', '--live'].includes(flag) || !file) throw Error('请使用 calcite visual check 或 record 并指定 YAML 或 JSON 计划');
  const c = parsePlan(file, await readFile(file, 'utf8'));
  const sdk = process.env.CALCITE_SDK || fileURLToPath(new URL('../../dist/index.js', import.meta.url));
  if (!existsSync(sdk)) throw Error('请将 CALCITE_SDK 指向已安装的 Calcite dist/index.js');
  for (const k of ['instance', 'target', 'version', 'player', 'title', 'out', 'mode'])
    if (typeof c[k] !== 'string' || !c[k].trim()) throw Error('缺少参数 ' + k);
  const local = c.world !== undefined;
  if (local) {
    if (c.server !== undefined || c.serverLog || c.readback) throw Error('单人世界不能指定服务器或控制台回读');
    if (!c.world || typeof c.world.name !== 'string' || !c.world.name.trim() || typeof c.world.create !== 'boolean')
      throw Error('单人世界需指定 world.name 和布尔值 world.create');
  } else if (typeof c.server !== 'string' || !c.server.trim() || typeof c.windowTitle !== 'string' || !c.windowTitle.trim()) {
    throw Error('联机计划需指定 server 和 windowTitle');
  }
  if (c.mods?.length && !c.loader) throw Error('模组需要指定 loader');
  if (c.cursor !== undefined && typeof c.cursor !== 'boolean') throw Error('cursor 必须是布尔值');
  if (!/^[a-zA-Z0-9_-]+$/.test(c.instance)) throw Error('实例名不合法');
  if (!isOfflineUsername(c.player)) throw Error('离线角色名须为 3–16 个 Unicode 字母、数字或下划线');
  if (/\P{ASCII}/u.test(c.player)) {
    const advice = local && c.version === '1.20.1' && !c.loader ? '原版 1.20.1 单人世界建议只用英文字母、数字或下划线。' : '';
    console.warn('角色名符合 Calcite 规则，但游戏版本或服务器可能拒绝非 ASCII 字符。' + advice);
  }
  if (c.scenario !== undefined) throw Error('请将场景写成 trials 数组，逐项指定操作和检查项');
  if (!Array.isArray(c.trials) || !c.trials.length) throw Error('trials 至少需要一个场景');
  const ids = new Set();
  for (const row of c.trials) validateTrial(row, ids);
  for (const [key, min, max] of [
    ['fps', 5, 60],
    ['minGameFps', 1, 120],
    ['softwareThreads', 1, 32],
    ['maxFps', 5, 260],
    ['crf', 0, 51],
    ['sampleMs', 15, 1000],
  ]) {
    if (c[key] !== undefined && (!Number.isInteger(c[key]) || c[key] < min || c[key] > max)) throw Error(key + ' 参数超出范围');
  }
  if (
    c.windowSize !== undefined &&
    !(
      Array.isArray(c.windowSize) &&
      c.windowSize.length === 2 &&
      c.windowSize.every((n, i) => Number.isInteger(n) && n % 2 === 0 && n >= (i ? 240 : 320) && n <= (i ? 2160 : 3840))
    )
  )
    throw Error('windowSize 需要偶数宽高 [320–3840, 240–2160]');
  if (c.minGameFps > (c.maxFps ?? 60)) throw Error('minGameFps 不能超过游戏帧率上限');
  if (c.memory !== undefined && (typeof c.memory !== 'string' || !/^[1-9]\d*[mMgG]$/.test(c.memory)))
    throw Error('memory 需要带 M 或 G 的内存大小');
  if (c.readback !== undefined && typeof c.readback !== 'boolean') throw Error('readback 必须是布尔值');
  if (existsSync(c.out)) throw Error('输出目录已存在，请换用新目录');
  if (!existsSync(dirname(c.out))) throw Error('请先创建验收输出的父目录');
  if (c.serverLog && !existsSync(c.serverLog)) throw Error('找不到目标子服日志');
  if (c.readback && !c.serverLog) throw Error('本机读回模式需要 serverLog');
  const mods = {};
  for (const path of c.mods ?? []) {
    const name = basename(path);
    if (!name.endsWith('.jar') || Object.hasOwn(mods, name)) throw Error('模组名重复或非 JAR');
    mods[name] = await sha(path);
  }
  const evidence = evidenceMode(c.evidence);
  const tools = [
    ['which', 'xdotool'],
    ['which', 'Xvfb'],
  ];
  if (evidence !== 'screenshots') tools.push(['which', 'xwininfo'], ['ffmpeg', '-version'], ['ffprobe', '-version']);
  for (const [bin, arg] of tools) {
    try {
      execFileSync(bin, [arg], { stdio: 'ignore' });
    } catch {
      throw Error('缺少采集依赖或无法运行 ' + (bin === 'which' ? arg : bin));
    }
  }
  console.log(
    JSON.stringify({
      local,
      trials: ids.size,
      evidence,
      modCount: Object.keys(mods).length,
      recording:
        evidence === 'screenshots' ? undefined : { fps: c.fps ?? defaults.fps, crf: c.crf ?? defaults.crf, minGameFps: c.minGameFps },
    }),
  );
  if (flag === '--check') return;
  // Always allocate a private Xvfb, even if the caller is already using a display.
  delete process.env.CALCITE_DISPLAY_KIND;
  // 未实测最合适的 llvmpipe 并行度时，保留 Mesa 或环境原有的调度策略。
  if (c.softwareThreads) process.env.LP_NUM_THREADS = String(c.softwareThreads);
  const { Client } = await import(pathToFileURL(resolve(sdk)));
  const bot = new Client({
    name: c.instance,
    version: c.version,
    loader: c.loader,
    server: c.server,
    world: c.world,
    account: { type: 'offline', username: c.player },
    mods: c.mods,
    render: 'always',
    memory: c.memory,
    // X11 input needs a mapped window inside that display. Background mode hides GLFW.
    background: false,
    reconnect: false,
    language: c.language ?? 'zh_cn',
    renderDistance: c.renderDistance ?? 3,
    maxFps: c.maxFps ?? 60,
    gpu: 'auto',
    startTimeoutMs: c.startTimeoutMs ?? 300000,
  });
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  async function gate(word, msg) {
    for (;;) {
      const value = (await rl.question(msg + '  [' + word + '，输入 status 核对现场]\n', { signal: AbortSignal.timeout(180000) })).trim();
      if (value === word) return;
      if (value !== 'status') throw Error('本次流程已停止');
      const { player, fps, screen } = await bot.state();
      const inv = await bot.inventory();
      console.log(
        JSON.stringify({
          mode: player?.gameMode,
          dimension: player?.dimension,
          screen,
          fps,
          slot: inv.selected,
          hand: inv.items.find((x) => x.slot === inv.selected)?.name,
        }),
      );
    }
  }
  let display;
  const xdo = (...args) =>
    execFileSync('xdotool', args, { encoding: 'utf8', timeout: 2000, env: { ...process.env, DISPLAY: display } }).trim();
  let joined = false;
  try {
    display = (await bot.start()).display;
    joined = true;
    if (!/^:\d+(\.0)?$/.test(display)) throw Error('未获得专用 X11 显示器');
    await bot.focusWindow();
    for (const [name, hash] of Object.entries(mods))
      if (hash !== (await sha(join(bot.gameDir, 'mods', name)))) throw Error('实例中的模组哈希不一致 ' + name);
    const windowId = xdo('getwindowfocus');
    const title = xdo('getwindowname', windowId);
    const size = () => {
      const box = xdo('getwindowgeometry', '--shell', windowId);
      return ['WIDTH', 'HEIGHT'].map((k) => Number(box.match(new RegExp('^' + k + '=(\\d+)$', 'm'))?.[1]));
    };
    const resize = (w, h) => {
      const [width, height] = size();
      if (w === width && h === height) return false;
      xdo('windowsize', '--sync', windowId, String(w), String(h));
      const [actualW, actualH] = size();
      if (w !== actualW || h !== actualH) throw Error('窗口尺寸与请求不符');
      console.log('采集窗口', w, h);
      return true;
    };
    if (c.windowSize) resize(...c.windowSize);
    console.log(JSON.stringify({ display, windowId, title }));
    await gate('begin', '请核实目标世界和资源包，记录原始状态，准备并确认目标模式与窗口');
    if (!title || xdo('getwindowname', windowId) !== (c.windowTitle ?? title) || xdo('getwindowfocus') !== windowId)
      throw Error('实际窗口标题或焦点不匹配');
    const state = await bot.state();
    if (state.player?.name !== c.player || state.player.gameMode !== c.mode) throw Error('玩家或模式不匹配');
    if (c.resourcePack) {
      const lines = (await readFile(join(bot.gameDir, 'logs', 'latest.log'), 'utf8')).split('\n');
      const packs = lines.filter((s) => s.includes('Reloading ResourceManager: ')).at(-1);
      if (!packs?.split('Reloading ResourceManager: ').at(-1).split(', ').includes(c.resourcePack))
        throw Error('最近一次资源重载未列出指定资源包');
    }
    const hooks = c.serverLog
      ? serverLog({
          path: c.serverLog,
          player: c.player,
          uuid: state.player.uuid,
          timeoutMs: 45000,
          sendCommand: c.readback ? async (command) => console.log('SERVER_READ ' + command) : undefined,
        })
      : {};
    const scenario = async ({ trial, gap }) => {
      for (const row of c.trials) {
        if (row.pauseBefore) await gap(row.pauseBefore, () => gate('ready', row.pauseBefore));
        await trial(row);
      }
    };
    const metadata = {
      target: c.target,
      local,
      version: c.version,
      loader: c.loader,
      resourcePack: c.resourcePack,
      mods,
      softwareThreads: bot.status().gpu?.backend === 'software' ? Number(process.env.LP_NUM_THREADS) || undefined : undefined,
    };
    await record(
      bot,
      {
        dir: c.out,
        display,
        player: c.player,
        title: c.title,
        subtitle: c.subtitle,
        summary: c.summary,
        mode: c.mode,
        resize:
          !c.windowSize && bot.status().gpu?.backend === 'software' && !c.trials.some((t) => t.allowScreen)
            ? () => {
                const [w, h] = size();
                const height = Math.round((854 * h) / w / 2) * 2;
                if (w <= 960 || height < 360 || height > 720) return false;
                return resize(854, height);
              }
            : undefined,
        evidence,
        allowScreen: c.trials?.[0]?.allowScreen === true,
        fps: c.fps,
        minGameFps: c.minGameFps,
        crf: c.crf,
        cursor: c.cursor ?? !c.trials.some((row) => row.steps.some((step) => step.move || String(step).startsWith('+mouse'))),
        sampleMs: c.sampleMs,
        metadata,
        windowId,
        ...hooks,
      },
      scenario,
    );
    console.log('已采集到 ' + c.out);
  } finally {
    try {
      if (joined) await gate('done', '先恢复临时状态并核实，再退出本次客户端');
    } finally {
      rl.close();
      await bot.stop();
    }
  }
}
main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
