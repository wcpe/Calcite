# 独立扩展 JAR

## 编译与发现

从实际运行的 Calcite 包取 `vendor/calcite-probe.jar`，仅加入编译 classpath，不要打进扩展。JDK 21 可用 `javac --release 8` 编译。项目若采用 Gradle，使用 `compileOnly(files("…/vendor/calcite-probe.jar"))`，按目标游戏 JVM 选择字节码级别。

在源集 `src/main/resources/META-INF/services/calcite.probe.api.CalciteExtension` 中每行写一个 public 实现类的全限定名。示例为 `example.calcite.StatusExtension`。实现类应有 public 无参构造。构建后用 `jar tf <jar>` 检查服务条目和对应的 `example/calcite/StatusExtension.class`；不要出现探针自己的 `calcite/probe/` 类。改包名时必须同步服务文件。

在 Calcite 源码仓库也可以运行 `npm run build:probe` 后执行 `node examples/extension-hud/build.mjs`。该示例注册 `hud.tablist`、`hud.bossbars`、`hud.sidebar`、`hud.title`，适合参照复杂读取、参数和变化事件。

## 独立编译示例

在安装好的 `calcite-probe-patterns` 技能目录下使用 JDK 21。以下为 PowerShell 示例，输出放到全新的临时目录，JAR 的路径在最后一行。编译时优先用 `JAVA_HOME` 下的工具。

```powershell
$api = Join-Path (npm root -g) '@wcpe/calcite/vendor/calcite-probe.jar'
$build = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString())
$service = Join-Path $build 'classes/META-INF/services'
New-Item -ItemType Directory -Path $service -Force | Out-Null
& "$env:JAVA_HOME/bin/javac" --release 8 -cp $api -d "$build/classes" assets/StatusExtension.java
if ($LASTEXITCODE) { throw 'compile failed' }
Set-Content -LiteralPath "$service/calcite.probe.api.CalciteExtension" -Encoding ascii -Value 'example.calcite.StatusExtension'
& "$env:JAVA_HOME/bin/jar" cf "$build/sample.jar" -C "$build/classes" .
if ($LASTEXITCODE) { throw 'package failed' }
Write-Output "$build/sample.jar"
```

`calcite launch --ext <JAR绝对路径> -V 1.21.11 --render off` 可以停在标题界面。输入 `:ext`、`:call sample.environment {}`、`:call sample.screen {}`、`:events ^sample[.]` 和 `:quit`。若需要 MCP 入参，运行 `calcite schema call_extension`。

## 数据契约

`id()` 给出扩展前缀，例如 `sample`。`command("screen", …)` 和 `emit("observed", …)` 分别产生 `sample.screen` 和 `sample.observed`，注册时不重复拼前缀。

- `command(name, description, schema, handler)` 的 schema 是 JSON Schema 对象，`list_extensions` 负责展示。处理器还应检查入参类型和范围。例如 `limit` 限制在 1 到 100，并拒绝小数。
- 参数为 `Map<String,Object>`。返回值用 JSON 支持的简单对象。查不到目标时按契约返回空值；动作缺少前提时抛 `CalciteException("not_in_game", "…")` 等可判断的错误。
- `onGameThread(task, 5000)` 的超时单位是毫秒。`call_extension.timeoutSeconds` 是秒。处理器可调用 `calcite.call("inventory", …)` 等内置操作，避免从渲染回调递归等待。
- `emit` 在没有控制器连接时不保留事件。验证一次操作时记录开始前的 `lastSeq`，调用后读取 `eventsSince({since})`，不要仅依赖 `init` 发出的单次事件。
- 可选帧回调用 `onFrame`、`onFrameStart` 或 `hookClock`，保留并关闭返回的句柄。检查是否有渲染器，勿在帧回调执行阻塞 I/O。

## 调用对照

| 入口 | 发现 | 调用 | 事件 |
| --- | --- | --- | --- |
| REPL | `:ext` | `:call sample.screen {}` | `:events ^sample[.]` |
| Node | `await bot.extensions()` | `await bot.call('sample.screen')` | `bot.eventsSince({name:'^sample[.]'})` |
| MCP | `list_extensions` | `call_extension {"name":"sample.screen","args":{}}` | `get_events {"name":"^sample[.]"}` |

多个客户端时用 `client` 选择目标。命令缺失时按“目标进程 → 绝对路径 → 服务文件 → 类名与构造方法 → 加载错误 → 命令名”的顺序排查。
