package calcite.probe;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.lang.reflect.Field;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class VisualSamplingTest {
    private final Ops ops = new Ops();
    private final Hooks hooks = new Hooks("default");
    private final VisualInputTest.Client mc = new VisualInputTest.Client();
    private VisualSampling sampler;
    private long now;

    @BeforeEach
    void attach() throws Exception {
        Ref ref = new Ref(Mappings.identity(), getClass().getClassLoader());
        Game game = new Game(ref, false);
        Field field = Game.class.getDeclaredField("minecraft");
        field.setAccessible(true);
        mc.player = null;
        field.set(game, mc);
        hooks.attachGame(game, ref);
        enableFrames(true);
        sampler = new VisualSampling(game, new VisualInput(game, ref), new Status(game, ref),
                hooks, () -> TimeUnit.MILLISECONDS.toNanos(now));
        sampler.register(ops);
    }

    private void enableFrames(boolean enabled) throws Exception {
        Field field = Hooks.class.getDeclaredField("frameHookActive");
        field.setAccessible(true);
        field.set(hooks, enabled);
    }

    private Map<?, ?> start(int period) throws Exception {
        return start(period, false);
    }

    private Map<?, ?> start(int period, boolean everyFrame) throws Exception {
        Map<String, Object> args = new java.util.HashMap<>();
        args.put("sampleMs", period);
        args.put("everyFrame", everyFrame);
        return (Map<?, ?>) ops.get("visual.sampling.start").run(new Args(args));
    }

    private Map<?, ?> take(String session, boolean stop) throws Exception {
        return (Map<?, ?>) ops.get(stop ? "visual.sampling.stop" : "visual.sampling.drain")
                .run(new Args(Collections.singletonMap("session", session)));
    }

    private void frame(long at, boolean rendered) {
        now = at;
        hooks.handleFrameStart(mc, rendered);
        hooks.handleFrameEnd(mc.window);
    }

    private static long timeUs(Object sample) {
        return (Long) ((Map<?, ?>) sample).get("capturedAtUs");
    }

    static final class DisconnectedScreen {
        final String reason = "test disconnect";
    }

    @Test
    void carriesTheDisconnectReasonInTheFinalBatch() throws Exception {
        String id = (String) start(40, true).get("session");
        mc.screen = new DisconnectedScreen();
        frame(1, true);
        Map<?, ?> sample = (Map<?, ?>) ((List<?>) take(id, true).get("samples")).get(0);
        assertEquals("DisconnectedScreen", sample.get("screen"));
        assertEquals("test disconnect", sample.get("disconnectReason"));
    }

    @Test
    void snapshotWorksWithoutFrameHooksAndIncludesBothViews() throws Exception {
        enableFrames(false);
        mc.overlay = new Object();
        Map<?, ?> s = (Map<?, ?>) ops.get("visual.snapshot").run(new Args(null));
        assertTrue(((Number) s.get("capturedAt")).longValue() > 0);
        assertEquals("2a", ((Map<?, ?>) s.get("window")).get("id"));
        assertEquals(true, ((Map<?, ?>) s.get("state")).get("loading"));
        assertEquals("unsupported", assertThrows(ProbeException.class, () -> start(40)).code());
    }

    @Test
    void keepsRealFrameTimesSkipsStallsAndDetachesEachBatch() throws Exception {
        Map<?, ?> started = start(40);
        String id = (String) started.get("session");
        long base = timeUs(started.get("initial"));
        frame(39, true);
        frame(40, false);
        frame(57, true);
        frame(80, true);
        Map<?, ?> first = take(id, false);
        List<?> samples = (List<?>) first.get("samples");
        assertEquals(2, samples.size());
        assertEquals(57_000L, timeUs(samples.get(0)) - base);
        assertEquals(3L, ((Map<?, ?>) samples.get(0)).get("frameIndex"));
        assertEquals(80_000L, timeUs(samples.get(1)) - base);
        assertEquals(0L, first.get("missed"));
        assertTrue(((List<?>) take(id, false).get("samples")).isEmpty());
        frame(215, true);
        frame(217, true);
        Map<?, ?> last = take(id, true);
        assertEquals(2L, last.get("missed"));
        List<?> tail = (List<?>) last.get("samples");
        assertEquals(1, tail.size());
        assertEquals(215_000L, timeUs(tail.get(0)) - base);
        frame(240, true);
        assertEquals(2, samples.size());
        assertEquals(1, tail.size());
        assertThrows(ProbeException.class, () -> take(id, false));
    }

    @Test
    void capturesEveryRenderedFrameWhenStrictModeIsEnabled() throws Exception {
        Map<?, ?> started = start(40, true);
        String id = (String) started.get("session");
        assertEquals("every-frame", started.get("mode"));
        frame(1, true);
        frame(2, true);
        frame(3, true);
        Map<?, ?> batch = take(id, true);
        assertEquals(3, ((List<?>) batch.get("samples")).size());
        assertEquals(0L, batch.get("missed"));
    }

    @Test
    void isolatesOwnersAndClearsIdleAndDisconnectedSessions() throws Exception {
        assertThrows(ProbeException.class, () -> start(14));
        assertThrows(ProbeException.class, () -> start(1001));
        String first = (String) start(15).get("session");
        assertEquals("sampling_active", assertThrows(ProbeException.class, () -> start(40)).code());
        sampler.disconnect();
        String second = (String) start(1000).get("session");
        assertThrows(ProbeException.class, () -> take(first, true));
        now = 29000;
        take(second, false);
        now = 30000;
        sampler.expire();
        assertThrows(ProbeException.class, () -> start(40));
        now = 59000;
        sampler.expire();
        assertThrows(ProbeException.class, () -> take(second, false));
        take((String) start(40).get("session"), true);
    }

    @Test
    void overflowAndReadErrorsFailClosedWithoutLeakingTheHook() throws Exception {
        String id = (String) start(15).get("session");
        for (int i = 1; i <= VisualSampling.CAPACITY + 1; i++) frame(15L * i, true);
        assertEquals("sampling_overflow", assertThrows(ProbeException.class, () -> take(id, false)).code());
        String next = (String) start(40).get("session");
        mc.window = null;
        frame(now + 50, true);
        assertThrows(ProbeException.class, () -> take(next, true));
        assertThrows(ProbeException.class, () -> start(40));
        mc.window = new VisualInputTest.Window();
        take((String) start(40).get("session"), true);
    }
}
