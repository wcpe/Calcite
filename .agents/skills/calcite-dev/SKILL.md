---
name: calcite-dev
description: 在 Calcite 客户端驱动源码仓库开发、构建、从当前 checkout 全局安装 calcite、验证 npm 全局链接或排查 Codex 调用旧构建。适用于维护 @wcpe/calcite 本身。使用已安装客户端或编写独立扩展时优先选对应的使用或扩展技能。
---

# 开发当前 checkout

先看 `git status --short --branch`、`package.json` 和本目录适用的 AGENTS.md。检查包名为 `@wcpe/calcite`、存在 `scripts/build-probe.mjs`。不自动切分支、拉取、提交或推送。

## 从源码更新全局 CLI

1. 在仓库根目录确认 Node 满足 `package.json#engines`，构建要有支持 `--release 8` 的 JDK，优先检查 `JAVA_HOME/bin/javac` 和 `jar`，不只看 PATH 的 `java`。本仓库可用 JDK 21。
2. 新 checkout 缺开发依赖，或锁文件改动需要干净安装时，运行 `npm ci --ignore-scripts`。它会重建 node_modules。已有匹配依赖可直接构建。
3. 用户要求更新全局安装时运行 `npm run dev:global`。它先构建探针、启动器 JAR 和 TS，再执行 `npm install -g . --ignore-scripts`，最后检查全局入口和 MCP。需要同时同步源码附带的 Agent Skills 时运行 `npm run dev:setup`，它在此基础上执行 `calcite skills install --global`。只做开发或审查时用 `npm run build`，不改变全局安装。
4. `npm run check:global` 可以单独重跑。它校验全局包与当前构建，验证 PATH，并用全局 CLI 握手、列出工具、查询客户端，不登录或开游戏。版本相同不代表内容相同。
5. 全局目录安装常是链接。确认链接目标再移动工作树或切分支；改源码后需重新构建。已启动的 MCP 进程和游戏进程仍可能使用旧代码。先结束自己启动的测试实例，重连 MCP，必要时重启测试客户端。不要停止别人的实例。

若 CLI 未命中，Windows 用 `Get-Command calcite -All`、`npm prefix -g`、`npm root -g`，Unix 用 `command -v calcite` 与 `npm root -g`。全局 CLI 不提供其他项目的 Node 模块解析。外部脚本在其项目内 `npm install <本仓库绝对路径>`，验证发布文件时用 `npm pack --dry-run --ignore-scripts` 检查文件清单。

## 按改动定位

| 工作 | 入口与验证 |
| --- | --- |
| CLI、命令或公开 API | `src/cli.ts`、`src/repl.ts`、`src/client.ts`、`src/types.ts`、`src/index.ts`；对应 `test/*.test.mjs` 从 dist 导入，先 `npm run build:ts` |
| MCP | `src/mcp/index.ts`、对应工具组、`shared.ts`；核对参数默认值、错误码和 client 路由，跑 `node --test test/mcp.test.mjs`，再用实际 stdio 入口验证 |
| 内置探针操作 | `probe/src/main/java/calcite/probe` 中按 `Ops.Module` 注册，在 `Probe.java` 装配。访问游戏状态走 `Game` 的游戏线程辅助方法；反射用 `Ref` 和映射。按操作用途评估 Client、REPL、MCP、文档和测试 |
| 独立 JAR | `probe/src/main/java/calcite/probe/api` 和 `examples/extension-hud`；运行 `npm run build:probe` 后 `node examples/extension-hud/build.mjs`。扩展用 `--ext`，无需改内置协议 |
| 启动与打包 | `src/client-core.ts`、`install.ts`、`launch.ts`、`scripts/prepare.mjs`、`package.json#files`。检查 `dist/cli.js`、`dist/index.js` 和两份 vendor JAR，目录链接不能证明 tarball 完整 |

## 验收和插件联调

- 运行与改动相关的定向测试，交付前用 `npm test` 覆盖构建、Node 与 probe JUnit。按范围运行 `npm run typecheck` 和 `npm run lint`，分开记录失败。需要下载 JUnit 时说明网络依赖。
- 项目技能可独立使用。安装外部 calcite-skill 时，`$calcite-usage` 负责驱动客户端，`$calcite-probe-patterns` 负责扩展，`$calcite-debug` 负责排障，`$calcite-e2e-testing` 负责真机断言，`$calcite-visual-acceptance` 负责截图、连续录像和逐场景复核。工具可见性以新会话的列表为准。
- 真机测试选择授权测试目标和独立实例。验收输入签名时分别取旧版和新版，核对游戏内状态变化。报告区分单元、MCP 握手、真机结果与未测项。不要在公开日志中附本机路径、账号、地址或凭据。
