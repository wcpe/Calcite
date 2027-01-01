import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const fields = (output) => Object.fromEntries([...output.matchAll(/^(\w+)=(-?\d+)$/gm)].map(([, key, value]) => [key, Number(value)]));

// X11 input and video must stay on this client's private display, pinned to the verified window.
export async function x11Target(bot, plan) {
  const { display } = bot.status();
  if (!/^:\d+(?:\.0)?$/.test(display)) throw Error('未获得专用 X11 显示器');
  const env = { ...process.env, DISPLAY: display };
  const xdo = async (...args) => (await execute('xdotool', args, { env, timeout: 2000 })).stdout.trim();
  await bot.focusWindow();
  const windowId = await xdo('getwindowfocus');
  if (!(Number(windowId) > 0)) throw Error('未获得有效的游戏窗口 ID');
  const title = await xdo('getwindowname', windowId);
  let region;
  const geometry = async () => {
    const { X: x, Y: y, WIDTH: width, HEIGHT: height } = fields(await xdo('getwindowgeometry', '--shell', windowId));
    if (![x, y, width, height].every(Number.isInteger) || width <= 1 || height <= 1) throw Error('无法核对窗口范围');
    if (region && (x !== region.x || y !== region.y || Math.abs(region.width - width) > 1 || Math.abs(region.height - height) > 1))
      throw Error('录制窗口位置或尺寸发生变化');
    return region ?? { x, y, width, height };
  };
  const resize = async (w, h) => {
    const { width, height } = await geometry();
    if (w === width && h === height) return false;
    await xdo('windowsize', '--sync', windowId, String(w), String(h));
    const box = await geometry();
    if (w !== box.width || h !== box.height) throw Error('窗口尺寸与请求不符');
    console.log('采集窗口', w, h);
    return true;
  };
  if (plan.windowSize) await resize(...plan.windowSize);
  const focused = async () => {
    if (bot.status().display !== display || Number(await xdo('getwindowfocus')) !== Number(windowId)) throw Error('焦点不在指定的游戏窗口');
  };
  return {
    description: { display, windowId, title },
    async verify() {
      if (!title || (await xdo('getwindowname', windowId)) !== (plan.windowTitle ?? title)) throw Error('实际窗口标题不匹配');
      await focused();
    },
    focused,
    geometry,
    resize:
      !plan.windowSize && bot.status().gpu?.backend === 'software' && !plan.trials.some((t) => t.allowScreen)
        ? async () => {
            const { width, height } = await geometry();
            const h = Math.round((854 * height) / width / 2) * 2;
            if (width <= 960 || h < 360 || h > 720) return false;
            return resize(854, h);
          }
        : undefined,
    async pointer(box) {
      const { X, Y } = fields(await xdo('getmouselocation', '--shell'));
      return { x: X - box.x, y: Y - box.y };
    },
    move: (x, y) => xdo('mousemove', '--window', windowId, String(x), String(y)),
    send(down, name) {
      const mouse = /^mouse[1-5]$/.test(name);
      return xdo((mouse ? 'mouse' : 'key') + (down ? 'down' : 'up'), mouse ? name.slice(5) : name);
    },
    videoOptions: {
      backend: 'x11grab',
      windowId,
      cursor: plan.cursor ?? !plan.trials.some((row) => row.steps.some((step) => step.move || String(step).startsWith('+mouse'))),
    },
    videoStart(recording) {
      if (recording.backend !== 'x11grab' || recording.region.fullScreen || Number(recording.region.windowId) !== Number(windowId))
        throw Error('窗口与预期不符');
      region = recording.region;
      return recording.startedAt;
    },
  };
}
