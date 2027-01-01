# 计划与录制

## 选择入口

真机验收默认使用 `evidence: both`。预检录屏和截图能力，使用可渲染的窗口，避免 `--render off`。每个关键操作单独分段，按预期变化设置 `shotMs`。操作前开始录屏，保留稳定后的画面再停录。渲染时从录像提取每段前、中、后三张截图。用户要求仅录像或截图时才相应改用 `video` 或 `screenshots`。

已启动且获准操作的客户端可直接调用 `client.screenshot({keep:false})` 取得 PNG。录屏使用 `client.startRecording(options)`、`client.recording()`、`client.stopRecording()` 或 `client.recordClip(3000, options)`。长录制在启动成功后用 `try/finally` 收尾。MCP 对应 `screenshot`、`start_recording`、`stop_recording`、`record_clip`，实际参数先查 `calcite schema start_recording`。自行录制时，记录视频起点和实际操作时刻，用本轮 MP4 编写 `review.yaml`，渲染时加 `--evidence both` 提取截图。

在 Linux X11 上指定 `{backend:"x11grab",windowId:"0x400005",fps:30,crf:18}`。将示例 ID 换为本客户端显示器上的已核实窗口。指定 ID 后，首帧时间来自 X11，找不到窗口就报错，拒绝全屏回退和覆盖文件。使用专用无遮挡的 Xvfb，保持窗口可见、位置及大小稳定。跨平台短片可选 `framebuffer` 并省略窗口 ID。联机测按键使用实时钟。

## 动作流畅度

- 直接把原片送入 `visual render`。不得另写转码脚本或预先抽帧、降分辨率、倍速重编码。需要观察慢动作时直接切换播放器倍速。录像来自多次采集时，分别渲染每次的时间轴。
- 监督式采集自动选择 GPU。不要强制禁用硬件。核对启动日志、`run.json` 中的 `quality.backend` 和 `quality.renderer`。软件渲染先用 `windowSize: [854, 480]`、`renderDistance: 3`，按需提高到 960×540。窗口宽高须为偶数。只有游戏帧率足够才选 60 FPS。指定 `memory: 6G` 可为大型模组调整内存。默认保留 Mesa 或现有 `LP_NUM_THREADS` 设置。仅在实测有改善时用 `softwareThreads`（1–32）调整本次 llvmpipe 并行度。
- 输入 `begin` 前或复位时可输入 `status` 读取模式、维度、FPS 和主手。录前跨三个一秒周期检查游戏帧率。软件渲染下未指定尺寸且没有 GUI 步骤时，大窗口持续低帧率会尝试等比例降至 854 宽后复测。涉及界面或像素坐标时先固定窗口和 GUI 缩放。
- 默认在游戏 FPS 中位数低于目标录制帧率的 80% 时告警。可设 `minGameFps: 24`，预检未达标或无读数则停止录制。每段同时看 `trials[].gameFps` 和成片参数。动作出现低帧时降低负载再验，仍偏低就注明局限并将流畅度标为证据不足，不能靠提高输出 FPS 补足游戏画面。

## 监督式多场景验收

`visual record` 在 Linux 和 Windows 启动专用测试客户端。原生截图模式无需视频工具。先按 [现场保护](session.md) 准备版本、真实资源包、键位和测试角色。标题菜单、未入服界面和其他平台用上节单次接口。

- Linux 使用 Xvfb、xdotool 和实际的窗口输入。视频另需 xwininfo、FFmpeg x11grab、libx264、ffprobe。联机使用允许离线角色的测试服，确认实际窗口标题和焦点。
- Windows 使用后台渲染的游戏实例。计划中的 `player` 默认选择已登录的同名 Microsoft 角色。在自有隔离测试环境，显式指定 `offlineRender: true` 才启用现有的离线渲染测试选项。预检显示所选账号类型，不登录或检查账号。录屏需要 PATH 中的 `ffmpeg.exe`（含 libx264）和 `ffprobe.exe`。视频由探针从游戏帧缓冲按实时时钟采集。录制前核对标题、渲染尺寸和玩家，采集期间窗口或尺寸变化会中止。
- Windows 的按键与鼠标事件直接交给该客户端的游戏输入处理器，不改变桌面焦点或发送系统按键。支持字母、数字、空格、方向键、Esc、Enter、Tab、F1–F12、Shift、Ctrl、Alt、`mouse1` 到 `mouse5` 和 GUI 中的 `move`。不支持的键名在预检时报错。依赖原生设备轮询的模组快捷键需单独验证。请省略 `cursor` 或用 `false`，回放按操作记录绘制指针。OS 级 `focus_window` 等命令仍限 Linux。

### 计划格式

新计划推荐使用 YAML 1.2（`.yaml` 或 `.yml`），也支持严格 JSON（`.json`）。通过文件扩展名选择解析器。`check` 和 `record` 使用相同的字段、默认值和校验规则。单个文件只放一个计划，顶层为对象。运行记录 `run.json` 和结果 `evidence.json` 使用 JSON。复核附注支持 YAML 和 JSON。

在 YAML 中，给版本号、服务器地址、角色名和按键字符串加引号，特别是 `'+1'` 和 `'-1'` 这样的数字键。等待毫秒数写整数，开关用 `true` 和 `false`。缩进用空格，注释用 `#`。

`player` 填离线角色名，使用 3–16 个 Unicode 字母、数字或下划线，例如 `player: '验收员_01'`。长度按 Unicode 码点计算，空格和连字符不合法。`instance` 仍用英文字母、数字、下划线或连字符。联机前另行确认代理和目标服允许该角色名，预检通过只说明符合本机规则。

### 单人世界

实测原版 1.20.1 的单人世界会在进入时拒绝中文角色名（`Invalid characters in username`），即使 Calcite 预检通过也建议只用英文字母、数字或下划线。

在空目录中导出 [带注释的 YAML 示例](../assets/singleplayer.yaml)。预检只检查本地条件。确认实例名空闲、允许创建测试存档后再运行 `record`。示例只观察画面，不自动发送输入。首次启动可能需要下载游戏资源。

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
player: 'DemoPlayer'
out: visual-run
windowTitle: 'Minecraft 1.20.1' # 填入实际窗口标题
mode: creative
title: 物品栏与模型对照
evidence: both
trials:
  - id: initial
    label: 初始状态
    steps: []
    settleMs: 2000
    checks: ['画面符合预期']
```

- 单机验收时移除 `server`，改用 `world: { name: VisualDemo, create: true, gameMode: creative }`。只在隔离实例授权新建存档时设置 `create: true`，复用已有测试世界设置 `false`。单机可省略 `windowTitle`，在 `begin` 前人工核对提示的标题，Linux 还需核实焦点。禁止组合单机与服务器回读。
- `mode` 是游戏模式。`target` 是报告中的目标标识，代理路由需独立核实。`mods` 是本地 JAR 路径数组，`loader` 采用本版 Calcite 的加载器格式。`resourcePack` 填最近一次资源重载的精确条目，如 `file/TestPack.zip`。记录资源包版本与实拍确认结果。
- 按键前缀为按下 `+` 和释放 `-`，数字为等待毫秒。例 `["+mouse1", 120, "-mouse1"]`。默认发现 GUI 就停止，预期有界面才设 `allowScreen`。仅观察可用空数组。`shotMs` 是相对输入起点的目标时刻，直接截图记录请求及返回时间，精度受采样间隔和渲染影响。`settleMs` 默认 1600。
- 在已打开的界面上操作时，在该段设置 `allowScreen: true`，用 `steps: [{move: [0.45, 0.3]}, 300, '+mouse1', 100, '-mouse1']` 等序列。先用截图核对目标位置，再替换示例坐标。原点是窗口左上角，横纵坐标各为 0 到 1。X11 窗口失焦、界面关闭或指针越界会中止相应操作。移动时默认按距离匀速滑向目标，到达后再执行后续操作。可用 `moveMs` 显式指定 0–5000 毫秒，0 为直接到达。移动耗时计入场景时长，预留界面响应时间后再截图。
- 要突出小字、提示或具体格子时可写 `steps: [{move: [0.45, 0.3], moveMs: 350, zoom: 1.85}, 900]`。`zoom` 取 1 到 3，控制回放放大倍数，不改变游戏视角或点击坐标。没有必要时省略。
- 计划含鼠标操作时默认关闭录制系统指针，避免双光标。仍可显式设置 `cursor`。实测起点、终点、移动时长和按下事件按段内毫秒写入 `cues`。仅 GUI 点击记录焦点。游戏内锁定准星时显示鼠标按键提示，不用锁定坐标绘制悬浮光标。未通过计划发送的操作不会自动补录。
- `fps` 录制默认 30，范围 5–60。`crf` 默认 18，范围 0–51，越低文件通常越大。`cursor` 控制光标。`maxFps` 控制游戏帧率上限，默认 60。`sampleMs` 默认 40，范围 15–1000。速度或着地读数缺失时停止。
- `sampling` 默认 `auto`，优先使用 JVM 逐帧回调，在到达采样时刻后记录第一个实际渲染帧。缺少回调时改为每周期一次合并快照，旧探针缺少快照接口时改为分别读取。可用 `frame`、`every-frame` 或 `snapshot` 强制指定模式。`every-frame` 记录每个实际渲染帧，适合需要和录像帧对齐的轨迹，`sampleMs` 只控制批量回收。采集中发生错误会中止该段，禁止将窗口变化、缓冲溢出等错误当成切换模式的理由。
- 核对 `run.json` 中每段的 `sampling.mode` 和 `sampling.missed`。后者统计跳过的采样周期。JVM 批量采样使用相对会话起点的微秒时间和帧序号，控制端批量回收不会改变实际采集时刻。用相邻 `history` 时间戳的实际差值分析动作，不能将目标采样周期当作每条记录的真实间隔。
- 自行定义 `trials`，每段使用唯一的 `id` 和 `label`。可选 `checks` 是检查项名称数组，只描述预期，采集阶段不填结果。需要人工核实时设置 `pauseBefore` 为提示文字，输入 `ready` 后继续。复核报告时使用附注记录实际结论。
- 可选 `serverLog` 读取本机子服新增的英文日志，按玩家 UUID 关联兼容的动作日志，只保留匹配的动作和状态字段。`readback: true` 还需操作者通过已授权控制台执行 [`SERVER_READ` 只读查询](session.md#监督运行)。查询使用本次角色的 UUID，返回日志按角色名匹配。缺少日志时在复核附注里补录脱敏后的可信回执。

```bash
calcite visual check plan.yaml
calcite visual record plan.yaml
calcite visual render visual-run --out preview
```

预检不启动游戏，也不能确认真实服务状态。运行时使用交互终端，核对子服、焦点、角色状态和资源包后输入 `begin`。每次 `ready` 前核实预期的起始条件，结束时先恢复并验证再输入 `done`。仅对提示出现的步骤作答。检查 `run.json` 中的 `incomplete`、覆盖场景、`screens` 界面变化和采样间隔，再做 [证据复核](evidence.md)。
