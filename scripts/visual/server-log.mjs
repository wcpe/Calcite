/** 只读取场景期间新增的英文控制台日志，保留动作和状态读数。 */
import { stripVTControlCharacters } from 'node:util';
import { open, stat } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { isOfflineUsername } from '../../dist/types.js';

export function serverLog({ path, player, uuid, sendCommand, timeoutMs = 1800 }) {
  if (!isOfflineUsername(player) || typeof uuid !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(uuid))
    throw Error('需要本次子服确认的测试角色名称和 UUID');
  let mark;

  async function linesFrom(start) {
    const file = await open(path, 'r');
    try {
      const end = await file.stat();
      const length = end.size - start.size;
      if (end.ino !== start.ino || end.dev !== start.dev || length < 0 || length > 4 * 1024 * 1024)
        throw Error('场景期间日志轮转、截断或超出读取上限，需另行核对');
      const data = Buffer.alloc(length);
      const { bytesRead } = await file.read(data, 0, length, start.size);
      return data
        .toString('utf8', 0, bytesRead)
        .split('\n')
        .slice(0, -1)
        .map((s) => stripVTControlCharacters(s).trimEnd());
    } finally {
      await file.close();
    }
  }

  async function query(field, re, evidence) {
    const cursor = await stat(path);
    // 用已核实的 UUID 定位玩家，回执仍按角色名匹配，避免把 Unicode 名称当作命令参数解析。
    await sendCommand('minecraft:data get entity ' + uuid + ' ' + field);
    const deadline = Date.now() + timeoutMs;
    do {
      await wait(100);
      const hits = (await linesFrom(cursor))
        .filter((s) => s.includes(' ' + player + ' has the following entity data: '))
        .map((s) => re.exec(s.split(' has the following entity data: ').at(-1)))
        .filter(Boolean);
      if (hits.length > 1) throw Error('服务端读数不唯一');
      if (hits.length === 1) {
        evidence.push(new Date().toISOString() + ' ' + field + ' ' + hits[0][0]);
        return hits[0][1];
      }
    } while (Date.now() < deadline);
    evidence.push(field + ' 未收到可解析的服务端读数');
  }

  return {
    async beforeTrial({ id }) {
      mark = { id, cursor: await stat(path) };
    },
    async observe({ id }) {
      if (mark?.id !== id) throw Error('没有对应的场景日志起点');
      const rows = await linesFrom(mark.cursor);
      mark = undefined;
      const actor = new RegExp('(?:^|\\s)actor=' + uuid + '(?:\\s|$)', 'i');
      const evidence = [],
        starts = [],
        misses = [];
      for (const line of rows) {
        if (!actor.test(line)) continue;
        const start = line.match(/\baction=([a-zA-Z0-9_.:-]+)\s+started=true\b/);
        const entry = line.match(/\bentry=([a-zA-Z0-9_.:-]+)\b.*?\b(NoMatch|Triggered)\b/);
        // 原始行可能同时包含其他玩家、地址和聊天内容。只提取判读需要的字段。
        if (start) {
          starts.push(start[1]);
          evidence.push('action=' + start[1] + ' started=true');
        }
        if (entry) {
          if (entry[2] === 'NoMatch') misses.push(entry[2]);
          evidence.push('entry=' + entry[1] + ' ' + entry[2]);
        }
      }
      const result = { evidence };
      if (starts.length + misses.length === 1) result.action = starts[0] ?? 'NoMatch';
      if (starts.length + misses.length > 1) evidence.push('同一场景有多个动作事件，请按预测键和时间人工核对');
      if (sendCommand) {
        const flying = await query('abilities.flying', /^([01])b$/, evidence);
        if (flying !== undefined) result.flying = flying === '1';
        const point = await query('Pos', /^\[([-+0-9eE.dD, ]+)\]$/, evidence);
        const pos = point?.split(',').map((x) => Number(x.trim().replace(/[dD]$/, '')));
        if (pos?.length === 3 && pos.every(Number.isFinite)) result.pos = pos;
      }
      return result;
    },
  };
}
