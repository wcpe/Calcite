# 出片与复核

以下命令从计划所在工作目录运行。产物放在项目忽略的 `.tmp/` 或用户指定目录。报告使用 Python 3.11+ 标准库。视频处理另需 FFmpeg、ffprobe，带字幕成片需要 libx264、libass 和支持中文的字体。用 `fc-match :lang=zh` 检查可用字体。脚本使用新目录，重试换一个目录名。

## 取得时间轴

新采集生成 `run.json` 和对应的原始 PNG 或 `raw.mp4`。先执行 `calcite visual render RUN --out PREVIEW` 查看 `index.html`。默认沿用采集模式。原片可用 `--evidence screenshots` 只取关键帧，或 `--evidence video` 只出视频，`both` 同时输出。原生截图无法还原连续动作，也不支持事后重选时刻。旧版 Calcite 验收若有原片、录制起点和已汇总的轨迹，用以下命令转换。三者必须来自同一次录制。

```bash
calcite visual import --video "$VIDEO" --start "$START" --trials "$TRIALS" \
  --title '飞行测试' --subtitle '创造模式' --out .tmp/replay
```

- `START` 为存放 Unix 毫秒整数的 `.start` 文件。旧格式可能按启动录制进程计时，需对照画面检查首帧偏移。
- `TRIALS` 为包含 `trials` 数组的 JSON。每项含唯一 `label`、带时区的 ISO `start` 与 `history`。数组各列依次为段内毫秒、X、Y、Z、三轴速度、着地标志。可选 `keys`、`duration`、`fps`、`mode`、`serverPos`、`flying`（0 或 1）、`accepted` 和已筛选的 `server` 日志。不要拿别轮的回执拼接。
- 只有每轮都确认做了复位时，才加 `--reset-ms 800` 标注下一轮前的复位窗口。精确复位时刻已知时，直接在副本 `run.json` 的 `gaps` 写实际起止时间。首尾复位也要单独标出。不要把复位算进动作位移。
- 新格式也可用于其他录制后端。顶层为 `title, subtitle, trials, gaps`，试次用 `id, label, startMs, endMs, history` 和可选 `inputs, inputMs, detail, fps, server`，间隔用 `startMs, endMs, label`。起止时间相对视频首帧，轨迹时间相对本段，片段不重叠。`incomplete=true` 的原片保留排查。

## 参数与标注

`--notes` 可选，按场景 ID 补充可读名称、参数、截图偏移与实际读回的证据。下例中的 ID 要替换成该轮真实 ID。旧脚本的简单按键序列会自动显示按键和预设毫秒数。预设间隔、X11 注入事件的时间差、整段输入流程耗时及游戏实际采到按键的时间是不同读数。复杂组合用 `detail` 写清条件。超长字幕会缩小字体，仍放不下时会在终端提示并截短。

核对完成后，可为某段显式指定 `"verdict":"通过"`、`"失败"`、`"未复现"` 或 `"证据不足"`。结论显示在报告和视频信息栏内，`note` 的详细依据保留在报告和 JSON。缺少判据时不要指定通过。未指定时只展示观测结果。

```json
{
  "takeoff": {"label":"双击空格 · 起飞","detail":"按住 120 ms · 间隔 125 ms","shotMs":720},
  "move-w": {"label":"W · 前进","detail":"持续 400 ms"}
}
```

`shotMs` 从本段输入起点计时。优先截动作最明显、伤害数字出现或状态变化的一帧。`note` 可记录判据、异常和复测结论。服务端字段 `server.pos` 是三维坐标数组，`server.flying` 是布尔值，`server.action` 记录确已启动的动作 ID 或明确的 `NoMatch`，`server.evidence` 放脱敏的关联行或命令回执。没有确认就留空，不能用客户端坐标代填。已采集的同名字段不会被附注覆盖。

```bash
calcite visual render .tmp/replay --notes .tmp/notes.json --out .tmp/preview
# 检查画面、字幕和 JSON 后，使用相同参数输出到新目录
calcite visual render .tmp/replay --notes .tmp/notes.json --out .tmp/final --pack
```

成片 `review.mp4` 在游戏窗口下方附加信息栏，不覆盖 HUD。字幕显示本段汇总值，不是逐帧实时坐标。按选定模式生成媒体文件，另附离线 `index.html`、`evidence.json` 和可选 `evidence.zip`。保留原片供对照。ZIP 只打包报告、所选媒体和 JSON，避免把整个测试目录、原始日志或凭据一起交付。录屏可能包含聊天、坐标、玩家名和服务器信息，分享前检查全片和输入 JSON，必要时先遮盖、匿名化或重录。

## 证据判读

- `deltaXYZ` 是末帧减首帧，`peakHorizontal` 和 `endHorizontal` 是相对起点的水平距离，`endPosError` 是客户端末位与随后服务端坐标的三维距离。`null` 表示缺少读数。持续惯性、采样延迟和刻间隔会造成差值。先看何时停稳，再核对落点。方向要结合 yaw 和地形解释。
- 回滚需要峰值后反向位移、服务端拒绝或位置校正等证据。有效后闪、障碍碰撞、主动转向和场景复位分别排除。未出现反向移动不能证明所有网络环境都不会回滚。
- 核对 `events` 的实际注入时刻、`maxSampleGapMs` 和游戏 FPS。录屏 20 FPS 不代表游戏跑到 20 FPS。双击未起飞、已飞行但无法移动、已降落必须分开统计。抽查片头、动作峰值、复位边界和片尾。用 ffprobe 验证时长，用 ZIP CRC 和 SHA-256 核对可读性与交付物身份。
