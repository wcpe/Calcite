---
name: calcite-visual-acceptance
description: 通用可视化验收。用离线 HTML 模板编排本地视频或截图，按时间轴组织检查项、结论与依据。也可使用 Calcite 真机采集 Minecraft Java 画面，或复核已有采集目录。
---

# Calcite 可视化验收

先核对范围、预期和现有证据。由用户的验收目标决定片段和检查项，避免提前填入结论。

## 按素材选择入口

- **手工编排**。执行 `calcite visual template --out review.html`，用浏览器打开空白模板。选择一段 MP4 或一组图片，填写标题和摘要，在时间轴上分段、添加检查项、定位画面。预览后可导出独立 HTML 或供命令行复用的 JSON。
- **已有视频或截图**。按 [离线编排与交付](references/evidence.md) 编写 [review.yaml](assets/review.yaml) 或 [review.json](assets/review.json)，执行 `calcite visual render review.yaml --out preview`。素材和文件名以本轮为准，无需游戏数据。
- **已有采集目录**。执行 `calcite visual render RUN --out preview`。在 `preview/index.html` 逐段核对画面、参数和实际读数。用 `--notes notes.yaml` 补充检查项、依据和结论。
- **需要新采集**。先读 [实例与恢复](references/session.md) 和 [录制流程](references/recording.md)。优先用 [单人 YAML](assets/singleplayer.yaml)，也支持 [JSON](assets/singleplayer.json)。按需编写 `trials` 和 `steps`。仅观察时用空数组，先执行 `calcite visual check plan.yaml`，获准后再执行 `calcite visual record plan.yaml`。核实资源包、窗口、角色和操作范围，完成或中断后恢复现场。

用 `calcite visual --help` 核对版本。开发分支可将 `calcite` 换成 `node /绝对路径/Calcite/dist/cli.js`，插件仓库可用 `node commands/calcite.mjs`。缺命令时指出实际入口，避免自行全局安装。

## 交付

验收报告按需提供视频、截图或两者，注明验证范围和未测项。检查项从待核对开始，操作执行成功不代表效果通过。视频核对前后变化，单张截图只证明当时可见状态。没有服务端证据时不要断言服务端结果。

点击操作需要对照实际输入和画面。优先使用采集记录中的鼠标焦点。旧片可手工标记，标明来源，避免把标注当作实测。按 [播放与卡片交付](references/evidence.md#播放与卡片交付) 核实暂停、片段范围、提示和下载。只有确认内容可交付时才用 `--card`，需要在聊天中展示时再调用 `show_visual_review`。宿主缺少交互能力时给独立卡片和原素材链接。

先核查媒体、文字、路径和 JSON，再按用户要求打包或逐组等待审批。原始素材保存在本地，不主动上传或操作远程分支。
