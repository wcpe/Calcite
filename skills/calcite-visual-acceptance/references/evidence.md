# 离线编排与交付

## 浏览器直接编排

`calcite visual template --out review.html` 导出一份可重复使用的空白模板。在浏览器本地打开，拖入一段浏览器支持的 MP4 或一组 PNG、JPEG、WebP。无需本地服务器、联网或游戏客户端。

1. 填写报告标题和验收摘要。拖动视频到片段起点，点「在此分段」。按时间顺序命名各段。图片按选择顺序分段，使用上一段、下一段切换。
2. 添加检查项、填写依据、选择结论。点「定位到此处」可将检查项关联到播放位置。拆分片段时，时间标记随素材保留。
3. 点「预览」。点击检查项定位，使用时间轴、倍速、片段循环、全屏和下载。关闭后缩为卡片。空格播放或暂停，左右键切换片段。
4. 「导出 HTML」生成含素材的单个只读文件，保留原件的画面、音轨和元数据，分享前先检查。素材总量超过 64 MiB 时导出 JSON，与原素材放在同一目录后使用命令行。导出前不要刷新编辑页。

## 用计划复用相同模板

推荐 [review.yaml](../assets/review.yaml)，也可直接用 [review.json](../assets/review.json)。替换示例中的文件名、标题、片段和检查项。媒体使用计划同目录或子目录的相对路径。`video` 指向 MP4，`startMs` 和 `endMs` 相对视频起点，片段按顺序且不重叠。首段默认从 0 开始，结束默认取下一段起点或片尾。`checks[].atMs` 为**相对本段起点**的毫秒数。点击后定位该帧，省略时定位片段开头。顶层可设 `compact: true` 让报告以卡片打开，点击展开。

```bash
calcite skills read calcite-visual-acceptance/assets/review.yaml > review.yaml
# 编辑标题、素材和时间点后执行
calcite visual render review.yaml --out preview
```

纯截图时省略 `video`。每段提供 `screenshots`，无需 FFmpeg、时间戳或轨迹。例如下方清单可直接更换文件名使用。

```yaml
title: 操作前后对照
summary: 复核指定区域的内容和布局。
trials:
  - label: 首次操作
    screenshots: [before.png, after.png]
    checks:
      - label: 结果符合预期
        verdict: 待核对
        note: 请查看两张图片的差异
```

未指定结论时保留待核对。可选 `通过`、`失败`、`未复现`、`证据不足`、`待核对`。有检查项时逐项计数。没有检查项时，片段本身计作一项。摘要填写实际范围和结论，不据输入成功自动判定通过。

## 复核 Calcite 采集

```bash
calcite visual render visual-run --out preview
calcite visual render visual-run --notes notes.yaml --out reviewed --pack
```

`visual-run` 含 `run.json` 和 `raw.mp4` 或原生 PNG。默认沿用采集模式。视频可用 `--evidence video` 只保留视频、`screenshots` 提取关键帧、`both` 同时生成两者。原生截图不能补录视频或更改采集时刻。采集中断的目录仅用于排查。

可选附注按真实片段 ID 编写，支持 YAML 和 JSON。`checks` 给出该段完整检查清单。没有检查项的旧记录也可以直接写片段的 `verdict` 和 `note`。`shotMs` 为视频截帧相对本段起点的毫秒数。原有 `server` 字段不能被附注覆盖。

```yaml
initial:
  label: 初始画面
  checks:
    - label: 画面符合预期
      verdict: 待核对
      note: 核实后填写依据
```

旧版录像有同一轮的 Unix 毫秒起点文件、带时区的 `start` 和含 `label`、`history` 的 `trials` 时，可先用 `calcite visual import --video original.mp4 --start capture.start --trials trials.json --title 测试记录 --out replay`。检查启动时刻与首帧的偏差，复位窗口只在已核实的情况下用 `--reset-ms` 标注。

## 产物与边界

- 用浏览器打开 `index.html`。说明和标记由 HTML 绘制，单独下载的 `review.mp4` 保留视频画面，不含页面标记。命令行处理视频需 FFmpeg 和 ffprobe，保留首条视频流，去除音轨和章节，播放器仍需支持原编码。截图报告和浏览器编排不依赖视频工具。
- `evidence.json` 保留核对数据和媒体 SHA-256。若有轨迹，`deltaXYZ` 为末位减初位，`maxSampleGapMs` 为最大采样间隔，`endPosError` 若有值则表示端服末位三维距离。预设输入、实际输入、游戏状态和服务端回执分别核对。
- `--pack` 生成 `evidence.zip`，仅含报告、结果和选定媒体。解压后打开 HTML，保持相对路径不变。先检查聊天、地址、姓名、坐标、元数据和附注，再决定是否分享。使用新的输出目录，避免覆盖。
