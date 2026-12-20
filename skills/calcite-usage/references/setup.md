# 安装、更新和卸载

先用 `calcite --version`、`calcite skills list` 与 `calcite skills status` 区分当前可执行文件、内置文档和 Agent 已安装的技能。全局 CLI 是 `calcite`，包名为 `@wcpe/calcite`。`calcite install 1.21.11` 下载 Minecraft 资源，不会安装 CLI 或技能。

## 从源码开发

在 Calcite 源码根目录使用符合 package.json 要求的 Node.js 和可编译 Java 8 的 JDK（如 JDK 21）。初次检出运行 `npm ci --ignore-scripts`。已具备开发依赖时使用 `npm run dev:setup` 构建、全局安装并同步技能。只需 CLI 时用 `npm run dev:global`，仅检查用 `npm run check:global`。不要把消费项目本身装成全局包。

## 从发行包使用

在目标版本发布到 npm 后，可以用 `npx @wcpe/calcite@latest setup --dry-run` 预览，再调用 `npx @wcpe/calcite@latest setup`。已装全局命令时可直接执行 `calcite skills install -g`。若只需项目内的一个技能，在项目根执行 `calcite skills install calcite-usage --project`。

- `calcite skills list calcite-usage/references` 列出可读参考文件，`calcite skills read calcite-usage --json` 返回文档对象。
- `calcite skills status` 检查全局安装。`calcite skills install` 可重复同步托管副本。已由其他工具管理的同内容技能会保留；有本地修改或名称冲突时先比较后处理。
- `calcite skills uninstall --dry-run` 预览待移除副本，去掉 `--dry-run` 才执行。`--project` 指当前目录的 `.agents/skills`。通过 Codex 插件或其他工具安装的技能要由原安装方管理。
- 要移除全局 CLI，先处理依赖它的插件和技能，再按用户要求执行 `npm uninstall -g @wcpe/calcite`。不要删除游戏数据目录。

## 与 Codex 配合

独立安装的通用技能提供操作说明，不自动注册 MCP、启用钩子或修改账号。需要完整 Codex 集成时，用 calcite-skill 提供的安装方式。若插件已提供同名技能，保留一份即可。`calcite mcp` 为标准输入输出服务，终端直接使用时不会打印交互提示；不要在同一宿主重复注册。
