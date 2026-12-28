#!/usr/bin/env node
/** 离线预检或启动一次有人监督的验收。由操作者核实目标、读回状态和复位。 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evidenceMode, record, validateTrial } from './capture.mjs';
import { flight, dodge } from './movement.mjs';
import { parsePlan } from './plan.mjs';
import { serverLog } from './server-log.mjs';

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
  if (!/^[a-zA-Z0-9_-]+$/.test(c.instance) || !/^[a-zA-Z0-9_]{1,16}$/.test(c.player)) throw Error('实例名或离线角色名不合法');
  if (!['flight', 'dodge'].includes(c.scenario) && !Array.isArray(c.trials)) throw Error('指定 flight、dodge 或 trials 数组');
  if (c.scenario === 'dodge' && !(c.origin?.length === 3 && c.origin.every(Number.isFinite)))
    throw Error('对照场景需要已核实的 origin 三维坐标');
  if (c.scenario !== undefined && (!['flight', 'dodge'].includes(c.scenario) || c.trials !== undefined))
    throw Error('请选择一种内置场景或 trials');
  const scenarioFor = (reset) => {
    if (c.scenario === 'flight') return flight(c.params);
    if (c.scenario === 'dodge') return dodge({ ...c.params, reset });
    return async ({ trial }) => {
      for (const row of c.trials) await trial(row);
    };
  };
  const ids = new Set();
  await scenarioFor(async () => {})({
    gap: async () => {},
    trial: async (row) => {
      validateTrial(row, ids);
      return { history: [[0, 0, 0, 0, 0, 0, 0, 0]] };
    },
  });
  if (!ids.size) throw Error('至少需要一个场景');
  for (const [key, min, max] of [
    ['fps', 5, 60],
    ['crf', 0, 51],
    ['sampleMs', 15, 1000],
  ]) {
    if (c[key] !== undefined && (!Number.isInteger(c[key]) || c[key] < min || c[key] > max)) throw Error(key + ' 参数超出范围');
  }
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
  console.log(JSON.stringify({ local, scenario: c.scenario, trials: ids.size, evidence, modCount: Object.keys(mods).length }));
  if (flag === '--check') return;
  // Always allocate a private Xvfb, even if the caller is already using a display.
  delete process.env.CALCITE_DISPLAY_KIND;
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
    const value = await rl.question(msg + '  [' + word + ']\n', { signal: AbortSignal.timeout(180000) });
    if (value.trim() !== word) throw Error('本次流程已停止');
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
    const reset = async () => {
      await gate('ready', '复位到已授权的起点，等待落地并确认朝向与冷却');
      const p = (await bot.state()).player;
      if (!p?.onGround || ![p.x, p.y, p.z].every((n, i) => Math.abs(n - c.origin[i]) < 0.1)) throw Error('尚未回到同一起点或未着地');
    };
    const scenario = scenarioFor(reset);
    const metadata = { target: c.target, local, version: c.version, loader: c.loader, resourcePack: c.resourcePack, mods };
    await record(
      bot,
      {
        dir: c.out,
        display,
        player: c.player,
        title: c.title,
        subtitle: c.subtitle,
        mode: c.mode,
        evidence,
        allowScreen: c.trials?.[0]?.allowScreen === true,
        fps: c.fps,
        crf: c.crf,
        cursor: c.cursor,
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
