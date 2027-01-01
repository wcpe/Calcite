// Windows plans use GLFW key codes and Minecraft input handlers, never SendInput or the desktop pointer.
const keys = new Map(
  Object.entries({
    space: 32,
    apostrophe: 39,
    comma: 44,
    minus: 45,
    period: 46,
    slash: 47,
    semicolon: 59,
    equal: 61,
    bracketleft: 91,
    backslash: 92,
    bracketright: 93,
    grave: 96,
    escape: 256,
    esc: 256,
    enter: 257,
    return: 257,
    tab: 258,
    backspace: 259,
    insert: 260,
    delete: 261,
    right: 262,
    left: 263,
    down: 264,
    up: 265,
    pageup: 266,
    pagedown: 267,
    home: 268,
    end: 269,
    shift: 340,
    shiftl: 340,
    leftshift: 340,
    ctrl: 341,
    control: 341,
    controll: 341,
    leftctrl: 341,
    alt: 342,
    altl: 342,
    leftalt: 342,
    shiftr: 344,
    rightshift: 344,
    controlr: 345,
    rightctrl: 345,
    altr: 346,
    rightalt: 346,
  }),
);

function input(name) {
  if (/^mouse[1-5]$/.test(name)) return { kind: 'button', button: Number(name.at(-1)) };
  const key = name.toLowerCase().replaceAll('_', '');
  let code = keys.get(key);
  if (/^[a-z0-9]$/.test(key)) code = key.toUpperCase().charCodeAt(0);
  if (/^f([1-9]|1[0-2])$/.test(key)) code = 289 + Number(key.slice(1));
  if (code === undefined) throw Error('Windows 采集不支持此按键：' + name);
  return { kind: 'key', code };
}

export function windowsOptions(plan) {
  if (plan.cursor === true) throw Error('Windows 帧缓冲不包含系统光标，请移除 cursor 或设为 false，回放会使用操作标记');
  if (plan.offlineRender !== undefined && typeof plan.offlineRender !== 'boolean') throw Error('offlineRender 必须是布尔值');
  if (plan.windowTitle !== undefined && (typeof plan.windowTitle !== 'string' || !plan.windowTitle.trim()))
    throw Error('windowTitle 需要非空的游戏窗口标题');
  for (const row of plan.trials) {
    const held = new Set();
    for (const step of row.steps) {
      if (typeof step !== 'string') continue;
      const { code } = input(step.slice(1));
      if (code === undefined) continue;
      if (step[0] === '-') held.delete(code);
      else if (held.has(code)) throw Error('请勿用不同名称重复按下同一按键');
      else held.add(code);
    }
  }
  return {
    account: plan.offlineRender ? { type: 'offline', username: plan.player } : { type: 'microsoft', name: plan.player },
    offlineRender: plan.offlineRender === true,
    background: true,
    gameArgs: plan.windowSize ? ['--width', String(plan.windowSize[0]), '--height', String(plan.windowSize[1])] : [],
  };
}

export async function windowsTarget(bot, plan) {
  const status = bot.status();
  if (status.headless || !status.probeConnected || !status.background) throw Error('Windows 采集需要专用的后台渲染实例和已连接的探针');
  const initial = await bot.visualWindow(true);
  const { id, width, height, framebufferWidth, framebufferHeight, title } = initial;
  if (!id || !title || ![width, height, framebufferWidth, framebufferHeight].every((n) => Number.isInteger(n) && n > 1))
    throw Error('无法核对游戏窗口及帧缓冲');
  if (plan.windowSize && (plan.windowSize[0] !== width || plan.windowSize[1] !== height))
    throw Error('游戏窗口尺寸与 windowSize 不匹配，实际为 ' + width + '×' + height);
  if (plan.windowTitle !== undefined && plan.windowTitle !== title) throw Error('实际游戏窗口标题不匹配');
  const validateWindow = (current, withTitle = false) => {
    if (current.id !== id || (withTitle && current.title !== title)) throw Error('游戏窗口已发生变化');
    if (
      current.width !== width ||
      current.height !== height ||
      current.framebufferWidth !== framebufferWidth ||
      current.framebufferHeight !== framebufferHeight
    )
      throw Error('录制窗口或帧缓冲尺寸发生变化');
    return current;
  };
  const read = async (withTitle = false) => validateWindow(await bot.visualWindow(withTitle), withTitle);
  const modifiers = new Map();
  const target = { id, width, height };
  return {
    description: { title, width, height, backend: 'framebuffer' },
    validateWindow,
    verify: () => read(true),
    focused: () => read(),
    geometry: () => ({ width, height }),
    pointer: () => read(),
    move: (x, y, screen) => bot.visualInput({ ...target, kind: 'move', x, y, screen }),
    async send(down, name, screen = '') {
      const event = input(name);
      const { code } = event;
      if (code >= 340 && code <= 346) {
        if (down) modifiers.set(code, 1 << ((code - 340) % 4));
        else modifiers.delete(code);
      }
      const mods = [...modifiers.values()].reduce((mask, bit) => mask | bit, 0);
      await bot.visualInput({ ...target, ...event, down, mods, screen: screen ?? '' });
    },
    videoOptions: { backend: 'framebuffer', clock: 'realtime', cursor: false },
    async videoStart(recording) {
      if (
        recording.backend !== 'framebuffer' ||
        recording.region.fullScreen ||
        recording.windowWidth !== width ||
        recording.windowHeight !== height ||
        recording.framebufferWidth !== framebufferWidth ||
        recording.framebufferHeight !== framebufferHeight
      )
        throw Error('实际录制目标与游戏帧缓冲不匹配');
      return bot.firstFramebufferFrame();
    },
  };
}
