---
name: calcite-debug
description: 排查 Minecraft Calcite CLI 找不到、全局版本或 JAR 过旧、Codex MCP 工具缺失、客户端秒退、探针未连接、截图失败、GUI 无响应或扩展命令不可见。根据日志和可重复的对照验证原因，不用于 Apache Calcite。
metadata:
  requires:
    bins: ["calcite"]
  cliHelp: "calcite doctor --help"
---

# 诊断 Calcite

先用 `calcite skills status` 和 `calcite schema get_state` 确认当前安装，结合 `calcite doctor` 检查运行环境。独立安装时无需插件辅助工具。记录失败的入口、目标版本、客户端名、错误码和最后一个成功步骤。优先做不改环境的检查。已有实例或世界可能含重要状态，避免清缓存、重置世界或杀死所有 Java 进程。

## 先找到故障层

1. **找不到命令或模块**。Windows 用 `Get-Command calcite -All`，Unix 用 `command -v calcite`。查看 `npm root -g` 下的 `@wcpe/calcite`，核对 `dist/cli.js` 和 `vendor`。源码仓库运行 `npm run check:global`，插件独立运行 `node commands/calcite.mjs doctor`。版本号相同仍可能是不同构建。
2. **只有文档工具或 MCP 握手失败**。`calcite_info` 读插件资料，`list_clients` 才查询运行服务。安装了 calcite-skill 时，从插件根用 `node commands/calcite.mjs verify` 启动独立探测进程，再对照当前宿主。检查桌面宿主 PATH 与终端差异，必要时指定绝对的 `CALCITE_PACKAGE_ROOT`。重连后使用新进程。stdio 的 stdout 只能写协议，日志写 stderr。
3. **列表为空或实例不对**。`list_clients` 只显示当前 MCP 进程管理的实例。先确认来源和名字，`get_state` 检查 `phase`、`probeConnected`、`game`、`gpu`。`get_logs` 使用 `client`、`limit`、`contains`、`source` 缩小范围。
4. **启动失败**。保留 `launch_client` 原始错误码。启动异常后管理器可能已移除实例，后续 `no_clients` 是次生现象。检查本机 `instances/<name>/logs/latest.log` 是否存在；可对指定测试目标用 `calcite --verbose launch … --no-reconnect` 复现，捕获 stderr。`calcite doctor` 会检查网络和本地账号环境，分享前脱敏。
5. **已进游戏但能力失效**。查 [错误码与最小复测](references/triage.md)，隔离运行时版本、扩展、渲染状态和输入路由。一次只更换一个条件，记录可复现的差异。

只报告验证过的原因。区分“修复”“暂时恢复”“尚未复现”。不要外发原始环境变量、登录文件、命令行账号信息、完整日志、IP 或本机路径。
