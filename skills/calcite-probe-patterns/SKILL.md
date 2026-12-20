---
name: calcite-probe-patterns
description: 编写、调试或审查 Calcite 的探针扩展 JAR、CalciteExtension、模组命令桥接或内置 probe 操作。适用于 Java 服务注册、游戏线程、Ref 映射、版本兼容和扩展事件。普通 Paper 插件开发或只操作客户端无需使用。
metadata:
  requires:
    bins: ["calcite"]
  cliHelp: "calcite schema call_extension"
---

# Calcite 探针与扩展

## 先选交付方式

- 增加项目专用的读取、操作和事件，优先独立扩展。实现 `calcite.probe.api.CalciteExtension`，通过 `--ext` 加载，沿用现成的命令发现与调用协议。
- 已有 Fabric、Forge 或 NeoForge 模组要提供测试入口时，使用 [模组桥接和内置操作](references/internals.md)。模组桥接与扩展的命令名前缀规则不同。
- 更改所有用户共享的底层能力才修改 Calcite 源码的 `Ops.Module`。仓库内先看 `$calcite-dev`，在本次改动影响的接口补测试。

## 从一个可运行的扩展开始

[StatusExtension.java](assets/StatusExtension.java) 注册 `sample.environment`、`sample.screen` 两个只读查询，后者通过映射读取屏幕并发出 `sample.observed` 事件。

1. 先核对目标版本的 `vendor/calcite-probe.jar`。独立安装可按 [扩展指南](references/extension.md) 编译。已安装 calcite-skill 插件时，也可从插件根运行 `node commands/calcite.mjs extension ./sample-build`，输出目录必须是新的。命令使用全局 Calcite 的探针 API 和本机 JDK，打印 JAR 路径。
2. 在有权限的测试实例启动时传入 JAR 绝对路径。CLI 用 `--ext`，Node 用 `extensions: [jar]`，MCP 用 `launch_client` 的 `extensions` 数组。不能给已运行客户端热挂载新 JAR。
3. 先 `list_extensions`，确认加载记录的 `ids`、`error` 和实际命令名，再调用 `call_extension {"name":"sample.environment","args":{}}`。查 `sample.screen` 后用 `get_events` 筛选 `^sample[.]observed$`，核对事件与结果。
4. 测试结束停止本次启动的客户端。有插件且只需验证示例时，`node commands/calcite.mjs e2e --title 1.21.11` 可直接构建、加载和调用，使用真实标题界面，无需测试服。

## 写自己的命令

- [独立扩展指南](references/extension.md) 给出服务文件、命名、错误、事件、输入 schema 和运行时验证方式。
- `init` 注册命令，处理器在工作线程运行。Minecraft 状态读取与写入置于 `calcite.onGameThread` 中，返回可序列化的快照。不要从渲染线程等待网络、长时间休眠或传回游戏对象。
- 通过 `calcite.ref()` 按官方名访问，重载使用 `ref.method` 指定参数类型。版本差异先看实际签名。区分未就绪、无数据与接口缺失，动作无法执行时给明确错误码。
- 新版与旧版输入事件差异用 `calcite skills read calcite-e2e-testing references/version-matrix.md` 核对。测试记录要分清编译成功、JAR 可发现和命令真实执行。
