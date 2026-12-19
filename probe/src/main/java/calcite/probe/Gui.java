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
