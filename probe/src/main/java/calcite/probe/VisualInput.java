package calcite.probe;

import java.lang.reflect.Method;
import java.util.LinkedHashMap;
import java.util.Map;

/** Windows visual plans use only this game's window and handlers. Never send desktop input. */
final class VisualInput implements Ops.Module {
    private final Game game;
    private final Ref ref;

    VisualInput(Game game, Ref ref) {
        this.game = game;
        this.ref = ref;
    }

    @Override
    public void register(Ops ops) {
        ops.add("visual.window", a -> game.readOnGameThread(() -> inspect(a.flag("title", false)), Game.TIMEOUT_MS));
        ops.add("visual.input", a -> game.onGameThread(() -> dispatch(a), Game.TIMEOUT_MS));
    }

    private long handle(Object window) {
        Object value = game.optCall(window, "handle");
        if (value == null) value = game.optCall(window, "getWindow");
        if (game.headless() || !(value instanceof Long) || (Long) value == 0) {
            throw new ProbeException("no_display", "No game window is available for visual capture");
        }
        return (Long) value;
    }

    Map<String, Object> inspect(boolean title) throws Exception {
        Object mc = game.requireMinecraft();
        Object window = ref.callOrFail(mc, "getWindow");
        long id = handle(window);
        Object mouse = ref.get(mc, "mouseHandler");
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        out.put("id", Long.toHexString(id));
        out.put("width", ref.callOrFail(window, "getScreenWidth"));
        out.put("height", ref.callOrFail(window, "getScreenHeight"));
        out.put("framebufferWidth", ref.callOrFail(window, "getWidth"));
        out.put("framebufferHeight", ref.callOrFail(window, "getHeight"));
        out.put("x", ref.get(mouse, "xpos"));
        out.put("y", ref.get(mouse, "ypos"));
        if (title) out.put("title", windowTitle(mc.getClass().getClassLoader(), id));
        return out;
    }

    /** Window identity and dimensions used by the in-JVM sampler. Mouse coordinates are intentionally omitted. */
    Map<String, Object> dimensions() throws Exception {
        Object mc = game.requireMinecraft();
        Object window = ref.callOrFail(mc, "getWindow");
        long id = handle(window);
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        out.put("id", Long.toHexString(id));
        out.put("width", ref.callOrFail(window, "getScreenWidth"));
        out.put("height", ref.callOrFail(window, "getScreenHeight"));
        out.put("framebufferWidth", ref.callOrFail(window, "getWidth"));
        out.put("framebufferHeight", ref.callOrFail(window, "getHeight"));
        return out;
    }

    boolean sameDimensions(Map<String, Object> expected) throws Exception {
        Map<String, Object> current = dimensions();
        for (String key : new String[]{"id", "width", "height", "framebufferWidth", "framebufferHeight"}) {
            Object a = expected.get(key);
            Object b = current.get(key);
            if (a == null ? b != null : !a.equals(b)) {
                return false;
            }
        }
        return true;
    }

    // Older LWJGL versions have no glfwGetWindowTitle. Read only the HWND owned by this GLFW window.
    private static String windowTitle(ClassLoader loader, long id) throws Exception {
        Class<?> glfw = Class.forName("org.lwjgl.glfw.GLFWNativeWin32", true, loader);
        long hwnd = (Long) glfw.getMethod("glfwGetWin32Window", long.class).invoke(null, id);
        if (hwnd == 0) throw new ProbeException("no_display", "GLFW has no Win32 window");
        Class<?> ptr = Class.forName("com.sun.jna.Pointer", true, loader);
        Class<?> win = Class.forName("com.sun.jna.platform.win32.WinDef$HWND", true, loader);
        Class<?> user = Class.forName("com.sun.jna.platform.win32.User32", true, loader);
        Object target = win.getConstructor(ptr).newInstance(ptr.getConstructor(long.class).newInstance(hwnd));
        char[] buffer = new char[1024];
        int length = (Integer) user.getMethod("GetWindowText", win, char[].class, int.class)
                .invoke(user.getField("INSTANCE").get(null), target, buffer, buffer.length);
        if (length <= 0 || length >= buffer.length - 1) throw new ProbeException("no_display", "Cannot verify the game window title");
        return new String(buffer, 0, length);
    }

    private boolean dispatch(Args a) throws Exception {
        Object mc = game.requireMinecraft();
        Object window = ref.callOrFail(mc, "getWindow");
        long id = handle(window);
        // Never interpret an ID from the controller as a pointer.
        if (!Long.toHexString(id).equals(a.str("id"))) throw new ProbeException("window_changed", "Game window changed");
        String kind = a.str("kind");
        boolean down = a.flag("down", false);
        if (down || "move".equals(kind)) {
            game.requirePlayer(mc);
            Object screen = game.screen(mc);
            String actual = screen == null ? "" : ref.simpleNamed(screen.getClass());
            if (!actual.equals(a.str("screen")) || game.optGet(mc, "overlay") != null
                    || !Integer.valueOf(a.integer("width", 0)).equals(ref.callOrFail(window, "getScreenWidth"))
                    || !Integer.valueOf(a.integer("height", 0)).equals(ref.callOrFail(window, "getScreenHeight"))) {
                throw new ProbeException("window_changed", "Game screen or size changed before input");
            }
        }
        int action = down ? 1 : 0;
        int mods = a.integer("mods", 0);
        if ("key".equals(kind)) {
            key(ref.get(mc, "keyboardHandler"), id, a.integer("code", -1), action, mods);
            return true;
        }
        Object mouse = ref.get(mc, "mouseHandler");
        if ("button".equals(kind)) {
            int button = a.integer("button", 0);
            if (button < 1 || button > 5) throw new ProbeException("bad_request", "Expected mouse1 through mouse5");
            if (button >= 4) {
                if (down) mouseEvent(mouse, "onScroll", id, 0, button == 4 ? 1 : -1);
            } else {
                // X11 numbering in the plan: left, middle, right. GLFW: left, right, middle.
                button(mouse, id, button == 1 ? 0 : button == 2 ? 2 : 1, action, mods);
            }
        } else if ("move".equals(kind)) {
            double x = a.num("x"), y = a.num("y");
            if (game.screen(mc) == null || !(x >= 0 && y >= 0 && x < a.num("width") && y < a.num("height"))) {
                throw new ProbeException("bad_request", "Move requires coordinates inside an open screen");
            }
            mouseEvent(mouse, "onMove", id, x, y);
        } else {
            throw new ProbeException("bad_request", "Unknown visual input kind");
        }
        return true;
    }

    private void key(Object handler, long id, int code, int action, int mods) throws Exception {
        if (code < 32 || code > 348) throw new ProbeException("bad_request", "Invalid GLFW key");
        Method legacy = ref.method(handler.getClass(), "keyPress", 5, "long", "int", "int", "int", "int");
        if (legacy != null) {
            legacy.invoke(handler, id, code, 0, action, mods);
            return;
        }
        String type = "net.minecraft.client.input.KeyEvent";
        Method modern = ref.method(handler.getClass(), "keyPress", 3, "long", "int", type);
        if (modern == null) throw new ProbeException("unsupported", "No compatible keyboard handler");
        modern.invoke(handler, id, action, ref.construct(type, code, 0, mods));
    }

    private void button(Object mouse, long id, int button, int action, int mods) throws Exception {
        Method legacy = ref.method(mouse.getClass(), "onPress", 4, "long", "int", "int", "int");
        if (legacy != null) {
            legacy.invoke(mouse, id, button, action, mods);
            return;
        }
        String type = "net.minecraft.client.input.MouseButtonInfo";
        Method modern = ref.method(mouse.getClass(), "onButton", 3, "long", type, "int");
        if (modern == null) throw new ProbeException("unsupported", "No compatible mouse button handler");
        modern.invoke(mouse, id, ref.construct(type, button, mods), action);
    }

    private void mouseEvent(Object mouse, String name, long id, double x, double y) throws Exception {
        Method event = ref.method(mouse.getClass(), name, 3, "long", "double", "double");
        if (event == null) throw new ProbeException("unsupported", "No compatible mouse handler for " + name);
        event.invoke(mouse, id, x, y);
    }
}
