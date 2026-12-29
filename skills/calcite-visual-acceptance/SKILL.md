---
name: calcite-visual-acceptance
description: 用 Calcite 做 Minecraft Java 真机测试、进服复测或可视化验收时使用。默认录屏、截取关键帧并在对话中内联展示视频卡片。也可复核已有视频、截图和采集目录，或用 HTML 模板编排检查项。
---

# Calcite 可视化验收

## 真机验收的默认流程

用户说“用 Calcite 测试验收一下”就按以下流程执行，无需再点名录屏、截图或卡片。用户指定仅截图、仅视频、禁止录制、仅本地保存或其他交付方式时按其要求执行。只查安装、接口或已有材料时不启动游戏。

1. 根据目标编排片段与预期。核对[实例与恢复](references/session.md)和[录制流程](references/recording.md)，确认版本、角色、世界或服务器、资源包与窗口。只操作已授权的目标。
2. 默认 `evidence: both`、30 FPS、CRF 18、GPU 自动发现。启动前用 `calcite visual check plan.yaml` 检查计划。优先用 `calcite visual record plan.yaml` 直接采集。软件渲染先用 854×480 到 960×540，观察录前读数和逐段游戏帧率。遇到低帧率先减小窗口或渲染距离再复测，保留告警。游戏帧率不足时不能认定动作流畅。在关键操作前开始录制，记录实际输入、检查点和状态读数，保留前、中、后关键帧。使用已启动客户端时也要采集这两类证据。只录目标窗口，结束或异常时停录并恢复现场。涉及鼠标时使用匀速移动，避免叠加系统光标。关键小字、数值和悬停结果可在对应 `move` 上设置 `zoom: 1.8` 到 `2`，其他位置保留默认视野和点击反馈。
3. **只用 Calcite 处理交付视频**。保留实时原片，不自行编写或调用额外脚本转码、降帧、拼帧、慢放、加字幕或压缩。使用卡片播放器的变速、标记和带效果下载。先本地渲染预览。逐项对照录像、截图和读数，核对鼠标焦点与点击时刻，对未证实的结果保留“待核对”或“证据不足”。核查画面、文字和附注中的隐私。视频通过复核后，默认在新目录执行 `calcite visual render RUN --notes notes.yaml --out delivery --card`，按实际路径替换参数，无附注时省略 `--notes`。仅截图时省略 `--card`，交付完整报告和截图文件。
4. **仅展示视频卡片**。按[卡片交付](references/evidence.md#播放与卡片交付)读取本轮 `delivery/cards.json`。`defaultDisplay` 为 `inline` 且视频可播放时，在 Codex 中用 `$visualize` 将 `inline[].file` 按顺序原样嵌入最终回复，覆盖全部片段。附完整报告、原片和关键截图入口。仅当用户明确要求 MCP 卡片或宿主弹窗且清单包含视频时才调用 `show_visual_review`。

使用 Calcite 自带的 HTML 播放器交付。检查右侧步骤和检查项能否定位到画面，核对媒体参数和游戏帧率告警。按[播放与卡片交付](references/evidence.md#播放与卡片交付)逐段核对 `cards.json` 的 `formats`，确认哪些卡片含 WebM 兼容视频。无法播放时说明受影响的片段，提供报告和可用证据链接，不用截图代替视频卡片。更新卡片时沿用原始素材及同一份附注，输出到新目录，无需重录。

缺少渲染能力时，先在授权范围内尝试支持画面的方式。仍受限时交付可取得的证据并说明缺项，不把纯协议读回当作视觉验收。不要自动上传原始素材或为展示卡片重启其他会话。

## 按素材选择入口

- **手工编排**。执行 `calcite visual template --out review.html`，用浏览器打开空白模板。选择一段 MP4 或一组图片，填写标题和摘要，在时间轴上分段、添加检查项、定位画面。预览后可导出独立 HTML 或供命令行复用的 JSON。
- **已有视频或截图**。按 [离线编排与交付](references/evidence.md) 编写 [review.yaml](assets/review.yaml) 或 [review.json](assets/review.json)，执行 `calcite visual render review.yaml --out preview`。素材和文件名以本轮为准，无需游戏数据。
- **已有采集目录**。执行 `calcite visual render RUN --out preview`。在 `preview/index.html` 逐段核对画面、参数和实际读数。用 `--notes notes.yaml` 补充检查项、依据和结论。
- **需要新采集**。优先用 [单人 YAML](assets/singleplayer.yaml)，也支持 [JSON](assets/singleplayer.json)。编写 `trials` 和 `steps`，仅观察时用空数组。先执行 `calcite visual check plan.yaml`，再在已授权的目标执行 `calcite visual record plan.yaml`。

用 `calcite visual --help` 核对版本。开发分支可将 `calcite` 换成 `node /绝对路径/Calcite/dist/cli.js`，插件仓库可用 `node commands/calcite.mjs`。缺命令时指出实际入口，避免自行全局安装。

注明验证范围和未测项。单张截图只证明当时的画面，服务端结果需要独立回执。手工补充的标记须注明来源。
