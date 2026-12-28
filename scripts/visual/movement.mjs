/** 移动验收模板。根据游戏键位、动作冷却和帧率调整各段时长，单位为毫秒。 */
export function flight({
  jump = 'space',
  directions = ['w', 's', 'a', 'd'],
  press = 120,
  interval = 125,
  second = 150,
  move = 400,
  settle = 1500,
} = {}) {
  const twice = ['+' + jump, press, '-' + jump, interval, '+' + jump, second, '-' + jump];
  const detail = '按住 / 松开 / 再按  ' + [press, interval, second].join(' / ') + ' ms';
  return async ({ trial }) => {
    const lift = await trial({ id: 'takeoff', label: '双击 ' + jump + ' · 起飞', steps: twice, detail, settleMs: settle });
    // 落地或已明确未飞行时，记录失败尝试并停止，不在地上跑出测试区。
    if (lift.history.at(-1)[7] || lift.server?.flying === false) return;
    for (const key of directions) {
      const row = await trial({
        id: 'move-' + key,
        label: '飞行方向键 ' + key,
        steps: ['+' + key, move, '-' + key],
        detail: '保持 ' + move + ' ms',
        settleMs: settle,
      });
      if (row.history.at(-1)[7] || row.server?.flying === false) return;
    }
    await trial({ id: 'land', label: '双击 ' + jump + ' · 退出飞行', steps: twice, detail, settleMs: settle });
  };
}

export function dodge({ reset, jump = 'space', alt = 'Alt_L', forward = 'w', delay = 185, overlap = 100, tail = 110, settle = 1640 } = {}) {
  if (typeof reset !== 'function') throw Error('对照场景需要已授权并验证落点的复位回调');
  return async ({ trial, gap }) => {
    const run = async (id, label, steps, detail) => {
      await gap('测试复位 · 返回起点', reset);
      await trial({ id, label, steps, detail, settleMs: settle });
    };
    await run('solo', '地面单按 ' + alt, ['+' + alt, 190, '-' + alt], '无方向键 · 190 ms');
    for (const moving of [false, true]) {
      for (const roll of [false, true]) {
        const steps = moving ? ['+' + forward] : [];
        steps.push('+' + jump, delay);
        if (roll) steps.push('+' + alt);
        steps.push(overlap, '-' + jump, tail);
        if (roll) steps.push('-' + alt);
        if (moving) steps.push('-' + forward);
        const id = moving ? (roll ? 'forward' : 'walk') : roll ? 'default' : 'jump';
        await run(
          id,
          [moving && forward, jump, roll && alt].filter(Boolean).join(' + '),
          steps,
          roll ? '预设延迟 ' + delay + ' ms · 重叠 ' + overlap + ' ms' : '对照组 · 保持跳跃键 ' + (delay + overlap) + ' ms',
        );
      }
    }
  };
}
