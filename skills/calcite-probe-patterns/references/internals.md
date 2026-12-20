# 模组桥接与内置操作

## 已有模组

从 `System.getProperties().get("calcite.commands")` 取对象，先判断是 Map；普通游戏启动没有这个对象时保持正常行为。放入带模组名前缀的完整命令名，例如 `mymod.status`。可注册 `Function<Map<String,Object>,Object>`、Callable、Runnable 或包含 `handler`、`description`、`schema` 的 Map。模组自行调度游戏线程。

`calcite.emit` 是 `BiConsumer<String,Object>`，事件名也自行加前缀。`list_extensions` 里这类命令的 source 为 `mod`。模组通过 `--loader`、`--mod` 加载。独立 CalciteExtension 走 `--ext`。

## 开发内置 probe

1. 在 `probe/src/main/java/calcite/probe` 中查相邻 `Ops.Module`。通过 `ops.add` 注册操作，参数用 `Args`，新模块在 `Probe.java` 的模块数组装配。`Game.onGameThread`、`withPlayer` 等负责调度和前提校验。
2. `Ref.cls`、`field`、`method`、`construct` 解析官方名。用 `ref.method(owner, name, arity, types...)` 区分重载，查找会遍历继承体系。`ref.construct` 接受匹配构造器的参数。不要将混淆名写成跨版本常量。
3. 明确失败语义。`optCall`、`optGet` 可用于可选字段和能力探测。需要做出动作时，应在不可执行时返回清晰的 `ProbeException`，不应仅凭反射未抛异常断言游戏状态发生变化。
4. 探针由 `scripts/build-probe.mjs` 编译为 Java 8 字节码，构建 classpath 不带外部依赖。测试代码可用 JUnit。`HookBridge` 有单独的打包步骤，避免自行打散或复制探针类。
5. `src/client.ts` 的 `requireProbe().request` 负责协议映射。按受众核对 `src/repl.ts`、`src/mcp/*.ts`、`src/index.ts` 和 README。独立扩展命令已有通用操作入口，无需逐个新增 MCP 工具。
6. 先 `npm run build:probe`，需要 TS 产物时 `npm run build:ts`，全量用 `npm test`。反射兼容性用目标版本真机验证。测试中使用缓存 mappings 的实际声明和参数，而不是对屏幕类名作固定字符串断言。
