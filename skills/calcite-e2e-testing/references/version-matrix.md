# 输入事件与坐标对照

本表用 1.20.1、1.21.11 两个样本描述 1.21.9 前后常见输入接口。对未知版本、模组或不同映射，先核对目标版本签名和实际类层次。优先按方法能力探测，避免对未来版本做假设。

| 方法 | 1.20.1 | 1.21.11 |
| --- | --- | --- |
| mouseClicked | double, double, int | MouseButtonEvent, boolean |
| mouseReleased | double, double, int | MouseButtonEvent |
| keyPressed / keyReleased | int, int, int | KeyEvent |
| charTyped | char, int | CharacterEvent |

`net.minecraft.client.input` 下的常见构造器为 `MouseButtonInfo(int button, int modifiers)`、`MouseButtonEvent(double x, double y, MouseButtonInfo info)`、`KeyEvent(int key, int scancode, int modifiers)` 和 `CharacterEvent(int codepoint, int modifiers)`。普通按键可从零修饰开始。事件注入不等同于按住组合键。

通过 `Ref.method` 查找实际重载和继承的接口方法。映射文件可用时，在 `CALCITE_HOME/mappings/<version>-client.txt` 检索 `GuiEventListener`、`ContainerEventHandler` 和具体屏幕类。有些版本使用无混淆官方名，缺少该文件不一定是错误。

`keypress` 按游戏绑定 ID，`key_gui` 按 GLFW 键名或十进制键码。当前实现中 `"1"` 会先被解析成整数 1，实体数字键 1 可传 `"49"`；输入文本用 `type_gui`。`e` 关闭背包取决于键位设置，Esc 是否关闭取决于当前屏幕处理器。

`get_gui` 的 `screen` 是运行时类名，可能已混淆。窗口像素输入传给 `click_gui`，探针内部按两个轴分别换算。需要将 GUI 坐标换回窗口像素时使用：

```text
windowX = guiX * windowWidth  / guiScaledWidth
windowY = guiY * windowHeight / guiScaledHeight
```

先校验四个尺寸为正值，避免重复缩放。原版生存背包通常以 176×166 的面板为基准，配方书、GUI 缩放和自定义屏幕会影响布局。优先核对当前截图，不要把固定像素或未取整的缩放比当作跨版本常量。
