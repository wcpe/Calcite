import { setTimeout as sleep } from 'node:timers/promises';

export const defaults = { fps: 30, crf: 18 };

// 游戏 FPS 由客户端周期性更新。不能把每次状态轮询当作一个新的渲染帧。
export function summarize(samples, target) {
  const rates = samples.filter((x) => Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  if (!rates.length) return { samples: 0, target, status: 'unknown' };
  const mid = Math.floor(rates.length / 2);
  const median = (rates[mid] + rates[rates.length - 1 - mid]) / 2;
  return { samples: rates.length, target, min: rates[0], median, max: rates.at(-1), status: median < target ? 'low' : 'ok' };
}

export function qualityNotice(label, reading) {
  if (reading.status === 'unknown') return label + '未读到游戏帧率，无法确认流畅度';
  if (reading.status === 'low')
    return (
      label + '游戏帧率偏低（中位数 ' + reading.median + ' FPS，目标 ' + reading.target + ' FPS），建议减小窗口、降低渲染距离或检查 GPU'
    );
}

// 预热后跨多个客户端 FPS 刷新周期取样。窗口调整只在监督式录制开始前完成。
export async function preflight(read, target, resize) {
  const measure = async () => {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      await sleep(1000);
      samples.push((await read()).fps);
    }
    return summarize(samples, target);
  };
  const initial = await measure();
  if (initial.status === 'low' && resize && (await resize())) return { initial, current: await measure() };
  return { current: initial };
}
