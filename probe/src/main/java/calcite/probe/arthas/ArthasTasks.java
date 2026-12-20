package calcite.probe.arthas;

import calcite.probe.ProbeException;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Runs Arthas commands asynchronously so long ones ({@code watch}, {@code trace}, {@code profiler}) do not block a
 * request.
 *
 * <p>Every command becomes a task with an id, a state and bounded output. The caller starts a task, then polls its
 * status or reads its output in slices; a task that outlives its timeout is interrupted, and {@code watch}/{@code
 * trace} that never match would otherwise wait forever.</p>
 */
public final class ArthasTasks {

    /** States a task moves through; the terminal ones never change again. */
    public static final String QUEUED = "QUEUED";
    public static final String RUNNING = "RUNNING";
    public static final String SUCCEEDED = "SUCCEEDED";
    public static final String FAILED = "FAILED";
    public static final String CANCELLED = "CANCELLED";
    public static final String TIMED_OUT = "TIMED_OUT";

    private static final int MAX_TASKS = 64;
    private static final int MAX_OUTPUT_CHARS = 1 << 20;

    private final ArthasRuntime runtime;
    private ExecutorService workers;
    private ScheduledExecutorService timer;
    private final Map<String, Task> tasks = new LinkedHashMap<String, Task>();
    private final AtomicLong sequence = new AtomicLong();

    public ArthasTasks(ArthasRuntime runtime) {
        this.runtime = runtime;
    }

    /** Submits {@code command}; returns its task id at once. */
    public synchronized String submit(final String command, final long timeoutMs) {
        ensurePools();
        final String id = "arthas-" + sequence.incrementAndGet();
        final long limit = timeoutMs <= 0 ? 30_000 : timeoutMs;
        final Task task = new Task(id, command, limit);
        synchronized (tasks) {
            prune();
            tasks.put(id, task);
        }
        task.state = QUEUED;
        task.timeout = timer.schedule(new Runnable() {
            @Override
            public void run() {
                task.timeout();
            }
        }, limit, TimeUnit.MILLISECONDS);
        task.future = workers.submit(new Runnable() {
            @Override
            public void run() {
                execute(task);
            }
        });
        return id;
    }

    private void execute(Task task) {
        if (!task.begin()) {
            return;
        }
        try {
            ArthasRunner runner = runtime.runner();
            if (runner == null) {
                task.fail("Arthas is not running; enable it with the arthas option");
                return;
            }
            Map<String, Object> result = runner.execute(task.command, task.timeoutMs, MAX_OUTPUT_CHARS);
            task.succeed(result);
        } catch (Throwable t) {
            task.fail(message(t));
        }
    }

    /** The task's state and message; {@code waitMs} waits up to that long for it to finish. */
    public Map<String, Object> status(String id, long waitMs) {
        Task task = find(id);
        if (task != null && waitMs > 0 && !task.done()) {
            task.await(waitMs);
        }
        return task == null ? missing(id) : task.describe();
    }

    /** A slice of the task's output, starting at {@code offset} characters. */
    public Map<String, Object> output(String id, int offset) {
        Task task = find(id);
        if (task == null) {
            return missing(id);
        }
        return task.output(offset);
    }

    /** Interrupts the task; unknown or finished tasks are reported as they are. */
    public Map<String, Object> cancel(String id) {
        Task task = find(id);
        if (task == null) {
            return missing(id);
        }
        task.cancel();
        return task.describe();
    }

    /** Every task, newest last. */
    public List<Map<String, Object>> list() {
        List<Map<String, Object>> out = new ArrayList<Map<String, Object>>();
        synchronized (tasks) {
            for (Task task : tasks.values()) {
                out.add(task.describe());
            }
        }
        return out;
    }

    /** Stops the pools; running tasks are interrupted so no Arthas code outlives the runtime. */
    public synchronized void shutdown() {
        if (timer != null) {
            timer.shutdownNow();
            timer = null;
        }
        if (workers != null) {
            workers.shutdownNow();
            workers = null;
        }
        synchronized (tasks) {
            for (Task task : tasks.values()) {
                task.cancel();
            }
            tasks.clear();
        }
    }

    private void ensurePools() {
        if (workers == null || workers.isShutdown()) {
            workers = Executors.newFixedThreadPool(2, daemon("calcite-arthas"));
        }
        if (timer == null || timer.isShutdown()) {
            timer = Executors.newSingleThreadScheduledExecutor(daemon("calcite-arthas-timer"));
        }
    }

    private Task find(String id) {
        synchronized (tasks) {
            return tasks.get(id);
        }
    }

    /** Keeps the map bounded by dropping the oldest finished tasks. */
    private void prune() {
        if (tasks.size() < MAX_TASKS) {
            return;
        }
        List<String> finished = new ArrayList<String>();
        for (Map.Entry<String, Task> entry : tasks.entrySet()) {
            if (entry.getValue().done()) {
                finished.add(entry.getKey());
            }
        }
        for (String id : finished) {
            if (tasks.size() < MAX_TASKS) {
                break;
            }
            tasks.remove(id);
        }
    }

    private static Map<String, Object> missing(String id) {
        Map<String, Object> map = new LinkedHashMap<String, Object>();
        map.put("taskId", id);
        map.put("state", FAILED);
        map.put("message", "No such task: " + id);
        return map;
    }

    public static String message(Throwable t) {
        Throwable cause = ProbeException.unwrap(t);
        String text = cause.getMessage();
        return text == null ? cause.toString() : text;
    }

    private static ThreadFactory daemon(final String name) {
        return new ThreadFactory() {
            private int n;

            @Override
            public synchronized Thread newThread(Runnable r) {
                Thread t = new Thread(r, name + "-" + (n++));
                t.setDaemon(true);
                return t;
            }
        };
    }

    /** One command's lifecycle, its output and its result. */
    private static final class Task {

        private final String id;
        private final String command;
        private final long timeoutMs;
        private final long startedAt = System.currentTimeMillis();
        private volatile String state = QUEUED;
        private volatile String message;
        private volatile Map<String, Object> result;
        private Future<?> future;
        private ScheduledFuture<?> timeout;
        private long finishedAt;

        Task(String id, String command, long timeoutMs) {
            this.id = id;
            this.command = command;
            this.timeoutMs = timeoutMs;
        }

        /** Moves to RUNNING unless a timeout or cancel got there first. */
        synchronized boolean begin() {
            if (!QUEUED.equals(state)) {
                return false;
            }
            state = RUNNING;
            return true;
        }

        synchronized void succeed(Map<String, Object> value) {
            if (done()) {
                return;
            }
            result = value;
            String reported = value == null ? null : String.valueOf(value.get("state"));
            state = "TIMED_OUT".equals(reported) ? TIMED_OUT : "CANCELLED".equals(reported) ? CANCELLED : SUCCEEDED;
            finish();
        }

        synchronized void fail(String reason) {
            if (done()) {
                return;
            }
            message = reason;
            state = FAILED;
            finish();
        }

        synchronized void timeout() {
            if (done()) {
                return;
            }
            message = "Timed out";
            state = TIMED_OUT;
            finish();
            interrupt();
        }

        synchronized void cancel() {
            if (done()) {
                return;
            }
            message = "Cancelled";
            state = CANCELLED;
            finish();
            interrupt();
        }

        private void interrupt() {
            Future<?> running = future;
            if (running != null) {
                running.cancel(true);
            }
        }

        private void finish() {
            finishedAt = System.currentTimeMillis();
            ScheduledFuture<?> scheduled = timeout;
            if (scheduled != null) {
                scheduled.cancel(false);
            }
        }

        synchronized boolean done() {
            return !QUEUED.equals(state) && !RUNNING.equals(state);
        }

        synchronized void await(long waitMs) {
            long deadline = System.currentTimeMillis() + waitMs;
            while (!done()) {
                long left = deadline - System.currentTimeMillis();
                if (left <= 0) {
                    return;
                }
                try {
                    wait(Math.min(left, 100));
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }

        synchronized Map<String, Object> describe() {
            Map<String, Object> map = new LinkedHashMap<String, Object>();
            map.put("taskId", id);
            map.put("state", state);
            if (message != null) {
                map.put("message", message);
            }
            map.put("command", command);
            map.put("seconds", Long.valueOf(((finishedAt == 0 ? System.currentTimeMillis() : finishedAt) - startedAt) / 100) / 10.0);
            if (done() && result != null) {
                map.put("result", result);
            }
            return map;
        }

        synchronized Map<String, Object> output(int offset) {
            Map<String, Object> map = describe();
            Object text = result == null ? null : result.get("output");
            String full = text == null ? "" : String.valueOf(text);
            int from = offset <= 0 ? 0 : Math.min(offset, full.length());
            map.put("offset", Integer.valueOf(from));
            map.put("content", full.substring(from));
            map.put("nextOffset", Integer.valueOf(full.length()));
            map.put("truncated", Boolean.valueOf(result != null && Boolean.TRUE.equals(result.get("truncated"))));
            return map;
        }
    }
}
