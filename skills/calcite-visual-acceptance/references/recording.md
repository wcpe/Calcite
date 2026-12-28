# 计划与录制

## 选择入口

已启动且获准操作的客户端可直接调用 `client.screenshot({keep:false})` 取得 PNG。录屏使用 `client.startRecording(options)`、`client.recording()`、`client.stopRecording()` 或 `client.recordClip(3000, options)`。长录制在启动成功后用 `try/finally` 收尾。MCP 对应 `screenshot`、`start_recording`、`stop_recording`、`record_clip`，实际参数先查 `calcite schema start_recording`。

在 Linux X11 上指定 `{backend:"x11grab",windowId:"0x400005",fps:20,crf:19}`。将示例 ID 换为本客户端显示器上的已核实窗口。指定 ID 后，首帧时间来自 X11，找不到窗口就报错，拒绝全屏回退和覆盖文件。使用专用无遮挡的 Xvfb，保持窗口可见、位置及大小稳定。跨平台短片可选 `framebuffer` 并省略窗口 ID。联机测按键使用实时钟。

## 监督式多场景验收

`visual record` 启动专用的 Linux 测试客户端，使用 Xvfb、xdotool 和实际的窗口输入。视频另需 xwininfo、FFmpeg x11grab、libx264、ffprobe。原生截图模式无需视频工具。先按 [现场保护](session.md) 准备版本、真实资源包、键位和测试角色。联机流程只适用于允许离线角色的测试服。标题菜单、未入服界面和其他平台用上节单次接口。

### 计划格式

新计划推荐使用 YAML 1.2（`.yaml` 或 `.yml`），也支持严格 JSON（`.json`）。通过文件扩展名选择解析器。`check` 和 `record` 使用相同的字段、默认值和校验规则。单个文件只放一个计划，顶层为对象。运行记录 `run.json`、复核附注 `notes.json` 和结果 `evidence.json` 继续使用 JSON。

在 YAML 中，给版本号、服务器地址和按键字符串加引号，特别是 `'+1'` 和 `'-1'` 这样的数字键。等待毫秒数写整数，开关用 `true` 和 `false`。缩进用空格，注释用 `#`。

### 单人世界

在空目录中导出 [带注释的 YAML 示例](../assets/singleplayer.yaml)。预检只检查本地条件。确认实例名空闲、允许创建测试存档后再运行 `record`。示例按顺序执行跳跃、打开物品栏、返回游戏。首次启动可能需要下载游戏资源。

```bash
calcite skills read calcite-visual-acceptance/assets/singleplayer.yaml > plan.yaml
calcite visual check plan.yaml
calcite visual record plan.yaml
calcite visual render visual-run --out preview
```

自动化脚本也可导出 [等价 JSON 示例](../assets/singleplayer.json)。将导出命令中的 `singleplayer.yaml` 换为 `singleplayer.json`，并在所有命令里使用 `plan.json`。两份示例的 `out` 相同，第二次采集前需改成新目录。

### 联机验收

保存下面的样例为 `plan.yaml`，换成获准使用的实例、目标、玩家、真实窗口标题和游戏模式。相对路径从命令工作目录解析，`out` 取新的目录名，父目录须存在。用非敏感的 `target` 别名，避免在计划中写入凭据。

```yaml
instance: visual-test
server: '127.0.0.1:25565'
target: private-test
version: '1.20.1'
player: DemoPlayer
out: visual-run
windowTitle: 'Minecraft 1.20.1' # 填入实际窗口标题
mode: creative
title: 物品栏与模型对照
evidence: screenshots
trials:
  - id: open
    label: 打开物品栏
    steps: ['+e', 100, '-e']
    allowScreen: true
    settleMs: 800
  - id: close
    label: 关闭物品栏
    steps: ['+Escape', 100, '-Escape']
    allowScreen: true
    settleMs: 800
```

- 单机验收时移除 `server`，改用 `world: { name: VisualDemo, create: true, gameMode: creative }`。只在隔离实例授权新建存档时设置 `create: true`，复用已有测试世界设置 `false`。单机可省略 `windowTitle`，在 `begin` 前人工核对提示的标题和焦点。禁止组合单机与服务器回读。
- `mode` 是游戏模式。`target` 是报告中的目标标识，代理路由需独立核实。`mods` 是本地 JAR 路径数组，`loader` 采用本版 Calcite 的加载器格式。`resourcePack` 填最近一次资源重载的精确条目，如 `file/TestPack.zip`。记录资源包版本与实拍确认结果。
- 按键前缀为按下 `+` 和释放 `-`，数字为等待毫秒。例 `["+mouse1", 120, "-mouse1"]`。默认发现 GUI 就停止，预期有界面才设 `allowScreen`。仅观察可用空数组。`shotMs` 是相对输入起点的目标时刻，直接截图记录请求及返回时间，精度受采样间隔和渲染影响。`settleMs` 默认 1600。
- `fps` 录制默认 20，范围 5–60。`crf` 默认 19，范围 0–51，越低文件通常越大。`cursor` 控制光标。`maxFps` 控制游戏帧率上限，默认 60。`sampleMs` 默认 40，范围 15–1000。速度或着地读数缺失时停止。
- 以 `scenario: flight` 替换整个 `trials` 字段即可依次测试双击起飞、W/S/A/D 和降落。`params` 支持 `press`、`interval`、`second`、`move`、`settle`，默认 120、125、150、400、1500 毫秒。起飞失败时余项未测。
- `scenario: dodge` 另需 `origin: [x, y, z]` 实测起点，依次执行单按 Alt、跳、跳加 Alt、前进跳、前进跳加 Alt。`params.delay`、`overlap`、`tail`、`settle` 默认为 185、100、110、1640 毫秒，`alt` 默认 `Alt_L`。每次按要求复位，隔离方向、地形与冷却影响。
- 可选 `serverLog` 读取本机子服新增的英文日志，按玩家 UUID 关联兼容的动作日志，只保留匹配的动作和状态字段。`readback: true` 还需操作者通过已授权控制台执行 `SERVER_READ` 只读查询，等待新日志。缺少日志时在复核附注里补录脱敏后的可信回执。

```bash
calcite visual check plan.yaml
calcite visual record plan.yaml
calcite visual render visual-run --out preview
```

预检不启动游戏，也不能确认真实服务状态。运行时使用交互终端，核对子服、焦点、角色状态和资源包后输入 `begin`。每次 `ready` 前核实落地、朝向和冷却，结束时先恢复并验证再输入 `done`。仅对提示出现的步骤作答。检查 `run.json` 中的 `incomplete`、覆盖场景、`screens` 界面变化和采样间隔，再做 [证据复核](evidence.md)。
