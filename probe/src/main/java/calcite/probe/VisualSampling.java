package calcite.probe;

import java.util.ArrayList;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.LongSupplier;

/** One controller-owned visual sampler. Only the game thread touches Minecraft objects.
 * Workers detach batches under the same lock and serialize them after releasing it. */
final class VisualSampling implements Ops.Module {
    static final int CAPACITY = 256;
    private static final long IDLE_NS = TimeUnit.SECONDS.toNanos(30);
    private final Game game;
    private final VisualInput visual;
    private final Status status;
    private final Hooks hooks;
    private final LongSupplier clock;
    private final long originNs;
    private final long originMs;
    private volatile Session active;

    VisualSampling(Game game, VisualInput visual, Status status, Hooks hooks, LongSupplier clock) {
        this.game = game;
        this.visual = visual;
        this.status = status;
        this.hooks = hooks;
        this.clock = clock;
        originNs = clock.getAsLong();
        originMs = System.currentTimeMillis();
    }

    @Override
    public void register(Ops ops) {
        ops.add("visual.snapshot", a -> game.readOnGameThread(
                () -> snapshot(clock.getAsLong(), hooks.frameIndex()), Game.TIMEOUT_MS));
        ops.add("visual.sampling.start", a -> start(a.integer("sampleMs", 40), a.flag("everyFrame", false)));
        ops.add("visual.sampling.drain", a -> take(a.str("session"), false));
        ops.add("visual.sampling.stop", a -> take(a.str("session"), true));
    }

    private Map<String, Object> snapshot(long now, long frame) throws Exception {
        Map<String, Object> sample = new LinkedHashMap<>();
        sample.put("capturedAt", originMs + TimeUnit.NANOSECONDS.toMillis(now - originNs));
        sample.put("frameIndex", frame);
        sample.put("window", visual.inspect(false));
        sample.put("state", status.stateOnGameThread(game.requireMinecraft()));
        return sample;
    }

    private static final class Session {
        final String id = UUID.randomUUID().toString();
        final long period;
        final boolean everyFrame;
        final SampleRing samples = new SampleRing(CAPACITY);
        final AtomicLong missed = new AtomicLong();
        final AtomicInteger inFlight = new AtomicInteger();
        long originNs;
        long originMs;
        volatile long next;
        volatile long lastDrain;
        volatile long lastFrame;
        Map<String, Object> window;
        volatile AutoCloseable hook;
        volatile Exception failure;
        volatile boolean closed;

        Session(int sampleMs, boolean everyFrame) {
            period = TimeUnit.MILLISECONDS.toNanos(sampleMs);
            this.everyFrame = everyFrame;
        }

        void detach() {
            if (hook == null) return;
            try {
                hook.close();
            } catch (Exception e) {
                failure = e;
            }
            hook = null;
        }
    }

    /** Single-producer render-thread, single-consumer controller-thread ring. */
    private static final class SampleRing {
        private final Object[] slots;
        private final int mask;
        private int producerIndex;
        private volatile int consumerIndex;
        private volatile int publishedIndex;

        SampleRing(int capacity) {
            if (Integer.bitCount(capacity) != 1) throw new IllegalArgumentException("capacity must be a power of two");
            slots = new Object[capacity];
            mask = capacity - 1;
        }

        boolean offer(Map<String, Object> sample) {
            int write = producerIndex;
            if (write - consumerIndex >= slots.length) return false;
            slots[write & mask] = sample;
            producerIndex = write + 1;
            publishedIndex = producerIndex;
            return true;
        }

        @SuppressWarnings("unchecked")
        List<Map<String, Object>> drain() {
            int read = consumerIndex;
            int write = publishedIndex;
            List<Map<String, Object>> out = new ArrayList<Map<String, Object>>(write - read);
            while (read < write) {
                int slot = read & mask;
                out.add((Map<String, Object>) slots[slot]);
                slots[slot] = null;
                read++;
            }
            consumerIndex = read;
            return out;
        }
    }

    private Map<String, Object> sample(Session s, long now, long frame) throws Exception {
        Map<String, Object> sample = new LinkedHashMap<String, Object>();
        sample.put("capturedAtUs", TimeUnit.NANOSECONDS.toMicros(now - s.originNs));
        sample.put("frameIndex", frame);
        Map<String, Object> state = status.visualStateOnGameThread(game.requireMinecraft());
        sample.put("screen", state.get("screen"));
        if (state.get("disconnectReason") != null) sample.put("disconnectReason", state.get("disconnectReason"));
        sample.put("loading", state.get("loading"));
        sample.put("inGame", state.get("inGame"));
        sample.put("fps", state.get("fps"));
        sample.put("player", state.get("player"));
        return sample;
    }

    private Object start(int sampleMs, boolean everyFrame) throws Exception {
        if (sampleMs < 15 || sampleMs > 1000) throw new ProbeException("bad_request", "sampleMs must be 15 to 1000");
        if (!hooks.isFrameHookActive()) throw new ProbeException("unsupported", "No render frame hook for visual sampling");
        Session s = new Session(sampleMs, everyFrame);
        synchronized (this) {
            if (active != null) throw new ProbeException("sampling_active", "A visual sampler is already active");
            s.lastDrain = clock.getAsLong();
            active = s;
        }
        // Do not hold the sampler lock while waiting for the game thread.
        boolean started = false;
        try {
            Object result = game.readOnGameThread(() -> begin(s), Game.TIMEOUT_MS);
            started = true;
            return result;
        } finally {
            if (!started) {
                synchronized (this) {
                    if (active == s) disconnect();
                }
            }
        }
    }

    private synchronized Object begin(Session s) throws Exception {
        if (active != s) throw new ProbeException("sampling_stopped", "Visual sampling was cancelled");
        long now = clock.getAsLong();
        s.originNs = now;
        s.originMs = System.currentTimeMillis();
        s.window = visual.inspect(false);
        Map<String, Object> reply = new LinkedHashMap<>();
        reply.put("session", s.id);
        reply.put("mode", s.everyFrame ? "every-frame" : "periodic");
        reply.put("timeOriginMs", s.originMs);
        reply.put("window", s.window);
        reply.put("initial", sample(s, now, hooks.frameIndex()));
        s.lastFrame = hooks.frameIndex();
        if (!s.everyFrame) s.next = now + s.period;
        s.hook = hooks.onFrame(ctx -> {
            if (ctx.rendered()) onFrame(s, ctx.frameIndex());
        });
        return reply;
    }

    private void onFrame(Session s, long frame) {
        s.inFlight.incrementAndGet();
        try {
            if (s.closed || s != active || s.failure != null) return;
            long now = clock.getAsLong();
            if (s.everyFrame) {
                if (frame > s.lastFrame + 1) s.missed.addAndGet(frame - s.lastFrame - 1);
                s.lastFrame = frame;
            } else {
                long late = now - s.next;
                if (late < 0) return;
                // Stay on the original time grid. Never backfill a stall with copies of this frame.
                long skipped = late / s.period;
                s.next += (skipped + 1) * s.period;
                s.missed.addAndGet(skipped);
            }
            if (!visual.sameDimensions(s.window)) {
                throw new ProbeException("window_changed", "Game window changed during visual sampling");
            }
            if (!s.samples.offer(sample(s, now, frame))) {
                throw new ProbeException("sampling_overflow", "Visual sampling buffer full; drain more frequently");
            }
        } catch (Throwable t) {
            s.failure = ProbeException.unwrap(t);
            s.detach();
        } finally {
            s.inFlight.decrementAndGet();
        }
    }

    private synchronized Object take(String id, boolean stop) throws Exception {
        Session s = active;
        if (s == null || !s.id.equals(id)) throw new ProbeException("sampling_stopped", "Unknown visual sampling session");
        if (stop || s.failure != null) {
            s.closed = true;
            s.detach();
            active = null;
            while (s.inFlight.get() != 0) {
                Thread.yield();
            }
        }
        if (s.failure != null) throw s.failure;
        Map<String, Object> batch = new LinkedHashMap<>();
        batch.put("samples", s.samples.drain());
        batch.put("missed", s.missed.getAndSet(0L));
        s.lastDrain = clock.getAsLong();
        return batch;
    }

    synchronized void expire() {
        if (active != null && clock.getAsLong() - active.lastDrain >= IDLE_NS) disconnect();
    }

    synchronized void disconnect() {
        if (active != null) {
            active.closed = true;
            active.detach();
        }
        active = null;
    }
}
