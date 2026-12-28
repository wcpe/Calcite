---
name: calcite-visual-acceptance
description: 用 Calcite 做 Minecraft Java 真机可视化验收。用户要截图对照、录屏、视频回放、动作参数、资源包验证或可分享的验收报告时使用。适合界面、模型、战斗、创造飞行和跳跃闪避，也能离线整理已有录像与轨迹。
---

# Calcite 可视化验收

先明确测试目标、用户允许的操作、预期结果和需要的证据。执行 `calcite visual --help` 确认当前版本。开发分支可把下文的 `calcite` 换成 `node /绝对路径/Calcite/dist/cli.js`。插件仓库可用 `node commands/calcite.mjs visual --help` 检查关联运行库。缺命令时报告版本和实际入口，避免自行全局安装。

## 选择证据

| 目标 | 计划中的 evidence | 验收要点 |
| --- | --- | --- |
| 界面、模型、物品栏、静态状态 | `screenshots` | 操作前后直接采集客户端 PNG，可指定动作中截图。无需 FFmpeg |
| 动作衔接、卡顿、切武器、回滚 | `video` | 连续录屏，核对按键时刻、运动轨迹与服端结果 |
| 用户需要两种证据或未指定 | `both` | 从同一原片取操作前、动作中和观察结束三帧，保留带参数的视频 |

## 执行与复核

1. 已有素材时直接读 [离线处理与判读](references/evidence.md)。单次看图可直接调用 `screenshot`，短片可用 `record_clip`。新建联机测试先读 [实例、资源包与恢复](references/session.md)，确认是获准的隔离角色、实例、子服和资源包。
2. 按 [计划与录制](references/recording.md) 准备验收计划。新计划优先用 [YAML](assets/singleplayer.yaml)（`.yaml` 或 `.yml`），已有 [JSON](assets/singleplayer.json) 计划可直接复用。先运行 `calcite visual check plan.yaml`，核实授权后再交互执行 `calcite visual record plan.yaml`。两个命令用同一文件。逐个场景串行，按实际结果读回。中断也要恢复角色、开关和本次进程。
3. 用 `calcite visual render RUN --out PREVIEW`，打开报告，逐个查看原图或连续片段。模型显示、攻击动画、命中和实际扣血分别核实。状态更新成功不能证明画面正确，单张截图不能证明没有回滚。用户只要排查时不改代码。
4. 记录判据、实际结果、关键时间与缺失证据。没有足够证据就保留待核对或标明证据不足。复查画面和 JSON，按 [出片与交付](references/evidence.md) 输出本地报告与可选压缩包。按用户要求逐组停下等待审批，不主动上传或操作远程分支。
