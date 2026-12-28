package calcite.probe;

import java.lang.reflect.Method;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Interaction with arbitrary open screens (custom UIs included), which the container/menu
 * operations cannot reach: custom screens are no containers, their buttons only answer mouse
 * events. Coordinates are window pixels — the same space screenshots are taken in — and are
 * converted to the gui-scaled space the screen renders in, so a click can be aimed straight
 * off a screenshot.
 */
final class Gui implements Ops.Module {

    private final Game game;
    private final Ref ref;

    Gui(Game game, Ref ref) {
        this.game = game;
        this.ref = ref;
    }

    @Override
    public void register(Ops ops) {
        ops.add("gui", a -> info());
        ops.add("guiclick", a -> click(a.num("x"), a.num("y"), a.integer("button", 0)));
        ops.add("guimove", a -> move(a.num("x"), a.num("y")));
        ops.add("guikey", a -> key(a.str("key")));
        ops.add("guitype", a -> typeText(a.str("text")));
    }

    /** The open screen (or none), its class, and the window/gui-scale dimensions needed to aim clicks. */
    Map<String, Object> info() throws Exception {
        return game.onGameThread(() -> {
            Map<String, Object> out = new LinkedHashMap<String, Object>();
            Object mc = game.requireMinecraft();
            Object screen = game.optGet(mc, "screen");
            out.put("screen", screen == null ? null : screen.getClass().getName());
            Object window = game.optCall(mc, "getWindow");
            if (window != null) {
                out.put("windowWidth", number(game.optCall(window, "getWidth")));
                out.put("windowHeight", number(game.optCall(window, "getHeight")));
                out.put("guiScaledWidth", number(game.optCall(window, "getGuiScaledWidth")));
                out.put("guiScaledHeight", number(game.optCall(window, "getGuiScaledHeight")));
            }
            return out;
        }, 5000);
    }

    /**
     * Presses a key inside the open screen as a press+release pair. Unlike {@code keypress} —
     * which injects the KeyMapping click edge that only gameplay-level key consumption polls —
     * this feeds the screen's own keyPressed/keyReleased chain, the path screens actually close
     * on (the inventory closes on its toggle key, every screen closes on Escape). Key names are
     * GLFW names case-insensitively ("escape", "enter", "e", "f5") or raw key codes as integers.
     * Fails fast when no screen is open or the key is unknown — guessing at input is worse.
     */
    Map<String, Object> key(final String keyName) throws Exception {
        final int code = keyCode(keyName);
        return game.onGameThread(() -> {
            Object screen = requireScreen();
            invokeKey(screen, "keyPressed", code);
            invokeKey(screen, "keyReleased", code);
            Map<String, Object> out = new LinkedHashMap<String, Object>();
            out.put("screen", screen.getClass().getName());
            out.put("key", keyName);
            out.put("keyCode", code);
            return out;
        }, 5000);
    }

    /**
     * Types text into the open screen (chat input, anvil rename, sign lines, search boxes) through
     * the screen's charTyped chain — one event per codepoint, exactly what a keyboard delivers.
     */
    Map<String, Object> typeText(final String text) throws Exception {
        return game.onGameThread(() -> {
            Object screen = requireScreen();
            int count = 0;
            for (int i = 0; i < text.length();) {
                int cp = text.codePointAt(i);
                i += Character.charCount(cp);
                invokeCharTyped(screen, cp);
                count++;
            }
            Map<String, Object> out = new LinkedHashMap<String, Object>();
            out.put("screen", screen.getClass().getName());
            out.put("characters", count);
            return out;
        }, 5000);
    }

    private Object requireScreen() throws Exception {
        Object mc = game.requireMinecraft();
        Object screen = game.optGet(mc, "screen");
        if (screen == null) {
            throw new ProbeException("no_screen", "No screen is open");
        }
        return screen;
    }

    /**
     * keyPressed/keyReleased across the input generations: legacy {@code (int key, int scancode,
     * int modifiers)} up to 1.21.8, {@code (KeyEvent)} since the input-event refactor. Scancode and
     * modifiers are zero — screens match bindings by keysym, and vanilla itself passes zero
     * modifiers for plain keys.
     */
    private void invokeKey(Object screen, String name, int code) throws Exception {
        Method legacy = ref.method(screen.getClass(), name, 3, "int", "int", "int");
        if (legacy != null) {
            legacy.invoke(screen, code, 0, 0);
            return;
        }
        Method modern = ref.method(screen.getClass(), name, 1, "net.minecraft.client.input.KeyEvent");
        if (modern != null) {
            modern.invoke(screen, keyEvent(code));
            return;
        }
        throw new ProbeException("unsupported", "Screen method not found on this client: " + name);
    }

    /** charTyped across generations: legacy {@code (char, int)}, modern {@code (CharacterEvent)}. */
    private void invokeCharTyped(Object screen, int codepoint) throws Exception {
        if (codepoint > 0xffff) {
            return; // legacy char cannot carry astral planes; vanilla keyboards never produce them either
        }
        Method legacy = ref.method(screen.getClass(), "charTyped", 2, "char", "int");
        if (legacy != null) {
            legacy.invoke(screen, (char) codepoint, 0);
            return;
        }
        Method modern = ref.method(screen.getClass(), "charTyped", 1, "net.minecraft.client.input.CharacterEvent");
        if (modern != null) {
            modern.invoke(screen, ref.construct("net.minecraft.client.input.CharacterEvent", codepoint, 0));
            return;
        }
        throw new ProbeException("unsupported", "Screen method not found on this client: charTyped");
    }

    /** {@code new KeyEvent(key, scancode, modifiers)} of the input-event generation. */
    private Object keyEvent(int code) throws Exception {
        return ref.construct("net.minecraft.client.input.KeyEvent", code, 0, 0);
    }

    /**
     * GLFW key codes by name. Keypad and obscure keys are reachable as raw integers
     * ("256" is escape too); letters/digits double as their printable characters.
     */
    private static int keyCode(String name) {
        String n = name.trim().toLowerCase(java.util.Locale.ROOT);
        try {
            return Integer.parseInt(n);
        } catch (NumberFormatException ignored) {
            // fall through to names
        }
        if (n.length() == 1) {
            char c = n.charAt(0);
            if (c >= 'a' && c <= 'z') {
                return 65 + (c - 'a'); // GLFW_KEY_A..Z are ASCII
            }
            if (c >= '0' && c <= '9') {
                return 48 + (c - '0');
            }
        }
        Integer hit = KEYS.get(n);
        if (hit != null) {
            return hit;
        }
        throw new ProbeException("unknown_key", "Unknown key '" + name + "'; use GLFW names (escape, enter, tab, space, "
                + "backspace, delete, insert, home, end, pageup, pagedown, up, down, left, right, f1-f12) "
                + "or a raw key code");
    }

    private static final Map<String, Integer> KEYS = keyTable();

    private static Map<String, Integer> keyTable() {
        Map<String, Integer> t = new LinkedHashMap<String, Integer>();
        t.put("space", 32);
        t.put("apostrophe", 39);
        t.put("comma", 44);
        t.put("minus", 45);
        t.put("period", 46);
        t.put("slash", 47);
        t.put("semicolon", 59);
        t.put("equal", 61);
        t.put("leftbracket", 91);
        t.put("backslash", 92);
        t.put("rightbracket", 93);
        t.put("grave", 96);
        t.put("escape", 256);
        t.put("esc", 256);
        t.put("enter", 257);
        t.put("tab", 258);
        t.put("backspace", 259);
        t.put("insert", 260);
        t.put("delete", 261);
        t.put("right", 262);
        t.put("left", 263);
        t.put("down", 264);
        t.put("up", 265);
        t.put("pageup", 266);
        t.put("pagedown", 267);
        t.put("home", 268);
        t.put("end", 269);
        t.put("capslock", 280);
        t.put("scrolllock", 281);
        t.put("numlock", 282);
        t.put("printscreen", 283);
        t.put("pause", 284);
        for (int i = 1; i <= 12; i++) {
            t.put("f" + i, 289 + i); // F1=290 .. F12=301
        }
        t.put("leftshift", 340);
        t.put("leftctrl", 341);
        t.put("leftcontrol", 341);
        t.put("leftalt", 342);
        t.put("leftsuper", 343);
        t.put("rightshift", 344);
        t.put("rightctrl", 345);
        t.put("rightcontrol", 345);
        t.put("rightalt", 346);
        t.put("rightsuper", 347);
        return t;
    }

    /**
     * Moves the pointer over the open screen at window pixel {@code x}/{@code y} by feeding the
     * screen's {@code mouseMoved} chain, so hover-only state (item tooltips, button highlights,
     * scrollbars) updates without a click. Fails fast when no screen is open.
     */
    Map<String, Object> move(final double x, final double y) throws Exception {
        return game.onGameThread(() -> {
            Object mc = game.requireMinecraft();
            Object screen = requireScreen();
            Object window = game.optCall(mc, "getWindow");
            double winW = number(game.optCall(window, "getWidth"));
            double winH = number(game.optCall(window, "getHeight"));
            double guiW = number(game.optCall(window, "getGuiScaledWidth"));
            double guiH = number(game.optCall(window, "getGuiScaledHeight"));
            if (winW <= 0 || winH <= 0 || guiW <= 0 || guiH <= 0) {
                throw new ProbeException("unsupported", "Window dimensions unreadable on this client");
            }
            double sx = x * guiW / winW;
            double sy = y * guiH / winH;
            Object mouse = game.optGet(mc, "mouseHandler");
            if (mouse != null) {
                // 容器屏的 hoveredSlot 在渲染帧里按 MouseHandler 坐标计算，光调屏幕 mouseMoved 不够。
                ref.setIfPresent(mouse, "xpos", x);
                ref.setIfPresent(mouse, "ypos", y);
            }
            invokeMouseMoved(screen, sx, sy);
            Map<String, Object> out = new LinkedHashMap<String, Object>();
            out.put("screen", screen.getClass().getName());
            out.put("x", sx);
            out.put("y", sy);
            Object hovered = null;
            Method findSlot = ref.method(screen.getClass(), "findSlot", 2, "double", "double");
            if (findSlot != null) {
                findSlot.setAccessible(true);
                hovered = findSlot.invoke(screen, sx, sy);
            } else {
                try {
                    hovered = ref.get(screen, "hoveredSlot");
                } catch (Exception ignored) {
                    // 非容器屏幕没有 hoveredSlot，属正常情况
                }
            }
            out.put("hovered", hovered != null);
            if (hovered != null) {
                Object stack = game.optCall(hovered, "getItem");
                if (stack != null && !Boolean.TRUE.equals(game.optCall(stack, "isEmpty"))) {
                    Object name = game.optCall(stack, "getHoverName");
                    if (name != null) {
                        out.put("hoveredItem", game.text(name));
                    }
                }
            }
            return out;
        }, 5000);
    }

    /**
     * Left/right-clicks the open screen at window pixel {@code x}/{@code y} as a press+release pair.
     * Fails fast when no screen is open — a silent miss would degrade automation into guessing.
     */
    Map<String, Object> click(final double x, final double y, final int button) throws Exception {
        return game.onGameThread(() -> {
            Object mc = game.requireMinecraft();
            Object screen = game.optGet(mc, "screen");
            if (screen == null) {
                throw new ProbeException("no_screen", "No screen is open");
            }
            Object window = game.optCall(mc, "getWindow");
            double winW = number(game.optCall(window, "getWidth"));
            double winH = number(game.optCall(window, "getHeight"));
            double guiW = number(game.optCall(window, "getGuiScaledWidth"));
            double guiH = number(game.optCall(window, "getGuiScaledHeight"));
            if (winW <= 0 || winH <= 0 || guiW <= 0 || guiH <= 0) {
                throw new ProbeException("unsupported", "Window dimensions unreadable on this client");
            }
            double sx = x * guiW / winW;
            double sy = y * guiH / winH;
            invokeMouse(screen, "mouseClicked", sx, sy, button);
            invokeMouse(screen, "mouseReleased", sx, sy, button);
            Map<String, Object> out = new LinkedHashMap<String, Object>();
            out.put("screen", screen.getClass().getName());
            out.put("x", sx);
            out.put("y", sy);
            out.put("button", button);
            return out;
        }, 5000);
    }

    /**
     * Calls {@code mouseMoved} so hover state updates through the same chain a real pointer uses.
     * Legacy {@code (double,double)} is the shape 1.14.4–1.20.1 (and later) screens take.
     */
    private void invokeMouseMoved(Object screen, double sx, double sy) throws Exception {
        Method legacy = ref.method(screen.getClass(), "mouseMoved", 2, "double", "double");
        if (legacy != null) {
            legacy.invoke(screen, sx, sy);
            return;
        }
        throw new ProbeException("unsupported", "Screen method not found on this client: mouseMoved");
    }

    /**
     * Calls {@code mouseClicked}/{@code mouseReleased} through the client mappings — production
     * runtimes carry obfuscated names, so a literal-name lookup would silently fail there.
     * A missing method is a hard failure: clicking nothing silently is worse than failing loudly.
     *
     * <p>Two API generations exist: up to 1.21.8 screens take {@code (double,double,int)}; since the
     * input-event refactor (1.21.9+) the same methods take {@code (MouseButtonEvent[,boolean])}. The
     * legacy shape is preferred when present — it needs no event construction — and the event shape
     * is assembled reflectively otherwise, so one probe serves both generations.
     */
    private void invokeMouse(Object screen, String name, double sx, double sy, int button) throws Exception {
        Method legacy = ref.method(screen.getClass(), name, 3, "double", "double", "int");
        if (legacy != null) {
            legacy.invoke(screen, sx, sy, button);
            return;
        }
        if ("mouseClicked".equals(name)) {
            Method m = ref.method(screen.getClass(), name, 2, "net.minecraft.client.input.MouseButtonEvent", "boolean");
            if (m != null) {
                m.invoke(screen, mouseButtonEvent(sx, sy, button), false);
                return;
            }
        } else if ("mouseReleased".equals(name)) {
            Method m = ref.method(screen.getClass(), name, 1, "net.minecraft.client.input.MouseButtonEvent");
            if (m != null) {
                m.invoke(screen, mouseButtonEvent(sx, sy, button));
                return;
            }
        }
        throw new ProbeException("unsupported", "Screen method not found on this client: " + name);
    }

    /** {@code new MouseButtonEvent(x, y, new MouseButtonInfo(button, 0))} of the input-event generation. */
    private Object mouseButtonEvent(double sx, double sy, int button) throws Exception {
        Object info = ref.construct("net.minecraft.client.input.MouseButtonInfo", button, 0);
        return ref.construct("net.minecraft.client.input.MouseButtonEvent", sx, sy, info);
    }

    private static double number(Object v) {
        return v instanceof Number ? ((Number) v).doubleValue() : 0;
    }
}
