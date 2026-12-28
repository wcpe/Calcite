# 控制方式与实例归属

## CLI 和 REPL

```sh
calcite --version
calcite versions -l 5
calcite install 1.21.11
calcite launch 127.0.0.1:25565 -V 1.21.11 -n Demo --render off --no-reconnect
```

`versions` 会联网，`install` 会下载游戏资源，二者都不安装 npm 包。`launch` 启动后输入 `:help` 查看本版交互命令。普通文本发聊天，`/` 开头执行游戏指令，`:` 开头是本地控制命令。仅查询状态时不要直接输入普通文本。

- 正版服务器先由用户在终端执行 `calcite login`，再用 `--microsoft`。不要代为查看账号文件或把授权码写入日志。
- 本地单人世界用 `calcite launch -w DemoWorld -V 1.21.11 -n Demo`，缺少存档时默认创建。启动前确认目标和是否允许创建。
- `--loader fabric`、`--loader forge`、`--loader neoforge` 与 `--mod` 配合。`--ext` 是探针扩展，不要求模组加载器。只加载来源可信、用户指定的文件。
- `calcite mcp` 是 stdio 协议进程，空闲时不打印欢迎信息。在 Codex 里直接用已注册工具，不要再开一个交互式 `calcite mcp` 等待文字回复。

## 接口对照

| 目的 | REPL | Node 客户端 | MCP |
| --- | --- | --- | --- |
| 世界与实体 | `:state` / `:around` / `:ents` | `state()` / `surroundings()` / `entities()` | `get_state` / `surroundings` / `get_entities` |
| 观察背包和容器 | `:inv` / `:container` | `inventory()` / `container()` | `get_inventory` / `get_container` |
| 用游戏键位开背包 | `:keypress key.inventory` | `keypress('key.inventory')` | `keypress {"key":"key.inventory"}` |
| 观察屏幕 | `:gui` | `gui()` | `get_gui` |
| 点击窗口像素 | `:clickgui 120 80 0` | `clickGui(120, 80)` | `click_gui {"x":120,"y":80,"button":0}` |
| 悬停窗口像素 | `:hovergui 120 80` | `moveGui(120, 80)` | `hover_gui {"x":120,"y":80}` |
| 屏幕内按键和输入 | `:guikey escape` / `:guitype hello world` | `keyGui('escape')` / `typeGui('hello world')` | `key_gui {"key":"escape"}` / `type_gui {"text":"hello world"}` |
| 游戏事件 | `:events [名称正则]` | `eventsSince({since})` | `get_events` / `wait_for` |
| 扩展 | `:ext` / `:call hud.tablist {"limit":5}` | `extensions()` / `call('hud.tablist',{limit:5})` | `list_extensions` / `call_extension` |
| 截图 | `:shot view.png` | `screenshot({ keep: true })` | `screenshot {"keep":true}` |
| 停动作 / 结束客户端 | `:stop` / `:quit` | `stopActions()` / `stop()` | `stop_actions` / `stop_client` |

事件示例为 `:events ^inventory`。`get_events` 是历史记录，`wait_for` 用于等之后出现的条件。需要无遗漏时先记录序号，再触发动作并查询新增事件。长任务如 `walk_to` 可传 `background: true`，用 `get_task` 查询。启动参数里的 `background` 控制窗口行为，两者含义不同。

## MCP 操作示例

下面是针对已授权本地服的工具参数，每行独立调用，按实际结果继续。`list_clients` 只列出本服务管理的客户端；`launch_client` 的标识参数为 `name`，后续为 `client`。客户端已存在时跳过启动，结束时只关闭本次新建的实例。

```text
list_clients     {}
launch_client    {"name":"Demo","version":"1.21.11","server":"127.0.0.1:25565","render":"off","reconnect":false}
get_state        {"client":"Demo"}
get_inventory    {"client":"Demo"}
stop_client      {"client":"Demo"}
```

`get_state` 是生命周期状态和可用的 `game` 快照，直连 `state()` 直接返回游戏状态。对需要长时间下载的启动调用，同时关注调用方的请求超时和 `launch_client.timeoutSeconds`。

## Node.js

在消费项目中安装匹配的包。要复用开发分支，在该项目内执行 `npm install <Calcite 源码绝对路径>`，先构建源项目。不要依赖全局 npm 的模块解析或通过包的私有 dist 子路径导入。

```js
import { Client } from '@wcpe/calcite';

const bot = new Client({ name: 'Observer', version: '1.21.11', server: '127.0.0.1:25565', render: 'off', reconnect: false });
try {
  await bot.start();
  const before = bot.lastSeq;
  console.log((await bot.inventory()).items.length);
  console.log(bot.eventsSince({ since: before, limit: 5 }));
} finally {
  await bot.stop();
}
```

## 渲染与录像

状态和多数探针操作可先用 `render: 'off'`。需要画面时选择当前平台、账号和显示环境支持的渲染方式，使用 `on-demand` 或 `always` 并检查实际 `headless`、`gpu` 和截图结果。`set_render` 无法给无渲染客户端补建图形上下文。`screenshot` 的图像内容是 PNG，`keep` 指游戏实例内保留文件。

录像需要 ffmpeg。`record_clip {"durationSeconds":3,"fps":30,"backend":"framebuffer"}` 录制固定时长；`start_recording` 和 `stop_recording` 成对使用。`clock: "fixed"` 控制客户端帧步进，不改变服务器时钟。分镜用 `record_storyboard` 或 `runStoryboard`。对外分享前检查画面中的聊天、用户名和服务器地址。
