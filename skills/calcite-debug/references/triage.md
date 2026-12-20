# 错误码与最小复测

## 本地环境与连接

| 证据 | 检查 | 最小复测 |
| --- | --- | --- |
| `ERR_PACKAGE_PATH_NOT_EXPORTED` | 包只导出根入口。外部驱动用公开 Client，MCP 使用 stdio，避免导入私有子路径 | 从消费项目导入 `@wcpe/calcite` |
| `ERR_MODULE_NOT_FOUND` | Node 按脚本所在项目找依赖；全局安装只提供 CLI。确认包是否预构建 | 核对消费项目 `npm ls @wcpe/calcite` 和全局安装的实际目录 |
| `no_clients` / `unknown_client` | 同一 MCP 进程是否成功启动，`client` 参数与启动的 `name` 是否一致 | 在同一会话 `list_clients`、`get_state` |
| `instance_busy` | 同名实例是否被正在运行的进程占用 | 复用现有实例或改用新测试名，勿删锁或抢占 |
| `server_unreachable` / `start_timeout` | 核实用户指定地址、服务器是否启动、客户端与服务端版本和调用方超时 | 对同一授权目标依次记录 preparing、starting、connecting、in_game |
| `crashed` / `Game exited with code null` | 保留第一条错误和 stderr；null 本身无法区分进程启动错误、信号或退出原因 | 固定 Java、版本与工作目录，比较无模组、无扩展的启动，再逐项恢复 |
| `not_logged_in` / `unknown_account` | 由用户在终端检查 `calcite accounts` 和登录状态 | 不要求用户粘贴凭据或账号缓存 |

`CALCITE_HOME` 默认是用户目录下的 `.calcite`，`CALCITE_PROBE_DIR` 不能含空格、逗号、等号、分号或引号。Node 中给 `process.env` 的属性赋 `undefined` 可能得到字符串 `"undefined"`，需要恢复未设置状态时用 `delete process.env.CALCITE_HOME`。检查路径是否为预期的绝对路径，不要在一次对照里同时改启动顺序和环境。

## 已连接后的分流

- `headless`、`renderer_unavailable`、`gpu_unavailable`。先看 `get_state` 中的实际模式、GPU 和回退原因。状态读取不要求截图；要截图需重新启动受支持的渲染会话。视频另查 ffmpeg。`key_press` 等窗口操作需要 Linux X11 和 xdotool。
- `no_screen`、`unknown_key`。先 `get_gui`。玩法键位用 `keypress`，打开的界面用 `key_gui`；文本框需要焦点。`type_gui` 返回的计数只表示分发过程，验证内容要读回或检查画面。当前源码会跳过部分非 BMP 码点，数字字符串按十进制键码解析。
- `extension_not_found`、`unknown_command`。先检查启动进程看到的绝对路径，再看 `list_extensions` 返回的错误、服务文件、类路径和命令前缀。构建后重启该测试客户端。
- `unsupported`。确认对应版本声明的方法名、参数类型和继承位置。检查 `mappings` 或无混淆模式，用 `calcite skills read calcite-e2e-testing references/version-matrix.md` 核对。不要把混淆后的屏幕名写死。
- `bad_loader`、`mod_loading_failed`。按游戏、Java、加载器、依赖模组的组合检查；`--ext` 加载的 Java 扩展和 `--mod` 模组分开排查。

一条有用的报告可写成“入口和目标版本，复现步骤，第一条错误，单变量对照结果，已复测范围，未解决项”。不要把一次重试成功解释成竞态。
