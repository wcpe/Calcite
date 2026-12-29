---
name: calcite-e2e-testing
description: 用 Calcite 验收 Minecraft 客户端、服务端交互、GUI、探针扩展或 MCP 改动。按目标选择无游戏自检、标题界面、私有 Paper 测试服、状态读回和视觉证据。适用于 Calcite 之外的消费项目，不替代普通 Bukkit 单元测试。
metadata:
  requires:
    bins: ["calcite"]
  cliHelp: "calcite schema get_state"
---

# Calcite 端到端验收

凡是真机验收，默认同时使用 `$calcite-visual-acceptance`。即使用户只说“测试验收”，也要在操作前准备录屏和关键帧截图。尊重用户指定的采集和展示范围。仅做工具发现或协议自检时无需录制。使用 Calcite 内置录制与分段回放，核对游戏实际帧率。禁止自行写脚本转码、抽帧或慢放。复核后默认按 `cards.json` 的 `inline[].file` 顺序内联展示视频卡片，附完整视频和关键帧。仅截图或视频无法播放时，提供报告和可用证据链接，不展示截图卡片。

## 独立使用

- 离线查 `calcite schema get_state` 与 `calcite schema key_gui`。要确认真实连接，先查运行服务的 `list_clients`，或在已获授权的测试目标上启动 CLI。
- 例如已有本机测试服时，`calcite launch 127.0.0.1:25565 -V 1.21.11 -n Demo --render always --no-reconnect`。进服后开始录制，依次执行 `:state`、`:inv`、`:keypress key.inventory`、`:gui`。确认屏幕已开后用 `:guikey escape`，再 `:gui` 观察屏幕关闭，停录并核实后 `:quit`。
- 只有 schema 或工具列表时不声称真机通过。命令参数以当前安装版本为准。

## 选用 calcite-skill 插件的验收命令

以下 `node commands/calcite.mjs` 示例仅在插件根目录运行。

| 场景 | 做法 | 能证明什么 |
| --- | --- | --- |
| 安装、工具发现、参数 schema | 从插件根运行 `node commands/calcite.mjs verify` | 实际 stdio 握手、工具存在、空实例查询；没有进游戏 |
| 探针与扩展 | `node commands/calcite.mjs e2e --title 1.21.11` | 真实客户端加载示例 JAR，MCP 发现、调用并读回事件；没有连接服务器 |
| 临时单人世界 | `node commands/calcite.mjs e2e --world 1.21.11` | 新实例创建独立世界，读背包，用 GUI 和示例扩展分别确认开屏、关屏，最后清理测试存档 |
| 进服、背包与输入 | 已获授权的独立测试服，或明确同意 Paper 测试及 EULA 后运行 `node commands/calcite.mjs e2e --paper 1.21.11 --accept-eula` | 临时本地服上打开背包、观察屏幕、Esc 关闭并读回 |
| 截图、UI 布局、视频 | 使用已具备渲染能力的授权会话，对照前后游戏状态与实际图像 | 可见结果和画面正确性；仅有 PNG 字节数不足以证明画面正确 |

脚本入口为插件根目录下的 `assets/e2e-harness.mjs`。标题界面和 Paper 测试均可能下载游戏依赖、写入缓存或创建实例。Paper 模式调用 `startPaperServer`，会写入 EULA 并生成世界，只使用独立临时目录与回环地址。未授权时保持在本地自检。禁止将个人存档或已有服务器目录用作临时服目录。

## 设计验收

- 固定版本和实例名，先观察初始状态，再发送动作并限时轮询目标状态。检查 MCP 的 `isError`，不要把工具返回和游戏状态混为一谈。记录异常时的真实阶段，避免启动失败后继续调用。
- GUI 键盘测试先 `keypress key.inventory`，轮询 `get_gui.screen` 非空，再 `key_gui escape` 并确认返回空屏。验证“未发送”时用测试前序号过滤新聊天，检查实际 `message` 字段，不能用“还有入服消息”排除泄漏。
- 物品移动测试先确认源槽和空目标槽，操作后用 `get_inventory` 核对物品 ID、数量和源槽变化。用 `click_slot` 测槽位，用 `click_gui` 测屏幕坐标。对非容器自定义 UI 观察实际界面或业务状态。
- 对输入兼容性改动，分别测一个旧签名版本和一个事件对象版本，例如 1.20.1 与 1.21.11。根据范围选择直连 API、REPL 或真正的 MCP，不把固定矩阵硬套到纯文档改动。
- 只清理本次创建的客户端、测试服务和临时文件，失败和超时也走 finally。报告版本、接口、断言前后值、是否真机、未测项。保留本轮原始证据，分享前检查画面和文字并脱敏。

按需读 [输入签名和像素换算](references/version-matrix.md)。
