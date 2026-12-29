---
name: calcite-usage
description: 使用 Minecraft Java 客户端驱动器 Calcite（@wcpe/calcite）做安装检查、启动/停止、进服、单人世界、聊天、移动、背包与界面操作、截图或录像。选择 CLI、REPL、Node.js API 或 MCP 工具。与 Apache Calcite SQL 无关。
metadata:
  requires:
    bins: ["calcite"]
  cliHelp: "calcite launch --help"
---

# 使用 Calcite

先区分目标是操作已有客户端、启动测试实例，还是只了解用法。优先复用用户指定的实例，不默认连接远程服务器或替用户登录。

收到真机测试、进服复测或验收请求时，在操作前使用 `$calcite-visual-acceptance`。除非用户另有要求，开启可渲染的客户端，录屏并保存关键帧。使用 Calcite 内置录制与分段回放，禁止自行写脚本转码、抽帧或慢放。核对游戏实际帧率和 `cards.json` 清单后，默认在对话中内联展示视频卡片，附完整视频和关键帧。仅截图或视频无法播放时，提供报告和可用证据链接，不展示截图卡片。普通查询和单次控制不自动录制。

## 先确认当前版本和可用入口

1. 运行 `calcite --version` 和 `calcite skills status`。找不到 CLI 时，按 [安装与更新](references/setup.md) 区分源码开发、npm 安装和 Codex 插件。仅询问用法时无需安装、启动游戏或登录。
2. 用 `calcite launch --help` 查本版选项，用 `calcite schema launch_client` 查 MCP 参数。`calcite skills list` 列出内置技能，`calcite skills read calcite-usage references/workflows.md` 离线读取同版示例。
3. 有 MCP 时，先用 `list_clients` 查看本服务管理的实例。可选的 `calcite_doctor` 仅检查运行包，不能证明已连接游戏。全局包更新后重连原 MCP 服务。
4. 启动故障查 `calcite skills read calcite-debug`。可独立使用 CLI、REPL 和公开 Node API，不要求预装 Codex 插件。

## 选择控制方式

| 目标 | 入口 | 验证 |
| --- | --- | --- |
| 在当前 Codex 对话里操作 | 使用已连接的 `calcite` 运行服务，先 `list_clients` 再 `get_state` | 指定 `client`，检查 `phase`、`probeConnected` 和 `game` |
| 人工交互 | `calcite launch 127.0.0.1:25565 -V 1.21.11 -n Demo --render off`，只在目标确有授权测试服时运行 | 进服后 `:state`、`:help`、`:quit` |
| 可重复脚本、事件、断言 | 本地项目引入 `@wcpe/calcite`，`new Client(options)`，在 `finally` 中 `await bot.stop()` | 读回状态或事件。全局 CLI 不会自动成为 Node 项目依赖 |
| 可视化验收 | `calcite visual --help`，计划与采集见 `$calcite-visual-acceptance` | 视频、截图与状态回执逐项核对 |
| 第三方能力 | `list_extensions`、`call_extension` 或加载可信 `--ext` JAR | 扩展开发见 `$calcite-probe-patterns`；测试方案见 `$calcite-e2e-testing` |

## 一次受控操作

- 新实例使用唯一 `name`，`launch_client` 接受 `server` 或 `world`，二者选一。两者都省略时停在标题界面。已有存档不希望误建时传 `world: { name, create: false }`。首次启动可能需要下载资源，明确目标版本。
- 先观察再操作。操作后轮询可验证的目标状态或查新增事件，使用有限超时。工具响应成功不保证游戏采纳了输入。
- `keypress` 是游戏键位，如 `key.inventory` 开背包。屏幕打开后用 `get_gui`、`key_gui`、`type_gui`、`click_gui`、`hover_gui`（悬停看 tooltip 等）。`key_press`/`mouse_click` 是另一路 OS 窗口输入，仅支持 Linux X11。容器物品优先 `click_slot`。
- 不向公共聊天发送测试文本。`type_gui` 修改输入框，Enter 可能发送或执行命令，Esc 用于取消，结果应读回验证。
- 停止本次创建的实例用 `stop_client`，不干扰其他实例。已有实例在用户希望继续操作时保持运行。

按需读 [控制方式对照与示例](references/workflows.md)，涵盖账号、加载器、事件、截图、录像和长任务。可用工具和字段以当前运行服务的 schema 为准。
