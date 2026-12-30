package calcite.probe;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class VisualInputTest {
    private final Ops ops = new Ops();
    private final Client mc = new Client();

    static final class Window {
        int width = 854;
        long getWindow() { return 42L; }
        int getScreenWidth() { return width; }
        int getScreenHeight() { return 480; }
        int getWidth() { return width * 2; }
        int getHeight() { return 960; }
    }

    static final class Client {
        Object player = new Object();
        Object screen;
        Object overlay;
        Window window = new Window();
        Client keyboardHandler = this;
        Client mouseHandler = this;
        double xpos, ypos;
        List<String> events = new ArrayList<>();
        boolean isSameThread() { return true; }
        Window getWindow() { return window; }
        void keyPress(long id, int key, int scan, int action, int mods) {
            events.add(id + ":key:" + key + ":" + action + ":" + mods);
        }
        void onPress(long id, int button, int action, int mods) {
            events.add(id + ":button:" + button + ":" + action);
        }
        void onScroll(long id, double x, double y) {
            events.add(id + ":wheel:" + y);
        }
        void onMove(long id, double x, double y) {
            xpos = x;
            ypos = y;
        }
    }

    @BeforeEach
    void attach() throws Exception {
        Ref ref = new Ref(Mappings.identity(), getClass().getClassLoader());
        Game game = new Game(ref, false);
        Field field = Game.class.getDeclaredField("minecraft");
        field.setAccessible(true);
        field.set(game, mc);
        new VisualInput(game, ref).register(ops);
    }

    private void input(Object... fields) throws Exception {
        Map<String, Object> args = new HashMap<>();
        args.put("id", "2a");
        args.put("width", 854);
        args.put("height", 480);
        args.put("screen", "");
        args.put("down", true);
        for (int i = 0; i < fields.length; i += 2) args.put((String) fields[i], fields[i + 1]);
        ops.get("visual.input").run(new Args(args));
    }

    @Test
    void mapsMouseButtonsAndWheelWithoutSendingExtraScrollOnRelease() throws Exception {
        for (int button = 1; button <= 5; button++) {
            input("kind", "button", "button", button);
            input("kind", "button", "button", button, "down", false);
        }
        assertEquals(Arrays.asList("42:button:0:1", "42:button:0:0", "42:button:2:1", "42:button:2:0",
                "42:button:1:1", "42:button:1:0", "42:wheel:1.0", "42:wheel:-1.0"), mc.events);
    }

    @Test
    void verifiesWindowAndScreenOnGameThreadButAllowsReleasesAfterResize() throws Exception {
        assertThrows(ProbeException.class, () -> input("kind", "key", "code", 87, "id", "0"));
        assertThrows(ProbeException.class, () -> input("kind", "key", "code", 87, "screen", "InventoryScreen"));
        assertThrows(ProbeException.class, () -> input("kind", "move", "x", 0, "y", 0));
        assertTrue(mc.events.isEmpty());
        input("kind", "key", "code", 87, "mods", 1);
        mc.window.width = 960;
        mc.overlay = new Object();
        assertThrows(ProbeException.class, () -> input("kind", "key", "code", 65));
        input("kind", "key", "code", 87, "down", false);
        assertEquals(Arrays.asList("42:key:87:1:1", "42:key:87:0:0"), mc.events);
    }

    @Test
    void pointerUsesLogicalCoordinatesAndRequiresTheSameScreen() throws Exception {
        mc.screen = new Object();
        assertThrows(ProbeException.class, () -> input("kind", "move", "screen", "Other", "x", 2, "y", 1));
        assertThrows(ProbeException.class, () -> input("kind", "move", "screen", "Object", "x", 854, "y", 1));
        input("kind", "move", "screen", "Object", "x", 853, "y", 479);
        Map<?, ?> info = (Map<?, ?>) ops.get("visual.window").run(new Args(null));
        assertEquals("2a", info.get("id"));
        assertEquals(854, info.get("width"));
        assertEquals(1708, info.get("framebufferWidth"));
        assertEquals(853.0, info.get("x"));
        assertEquals(479.0, info.get("y"));
    }
}
