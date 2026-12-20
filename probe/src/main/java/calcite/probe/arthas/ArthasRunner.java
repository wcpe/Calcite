package calcite.probe.arthas;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Executes Arthas commands inside the running JVM and collects their structured results.
 *
 * <p>No telnet or HTTP is involved: a session is created directly through the {@code SessionManager}, a job is
 * built from the tokenised command line and every {@code ResultModel} the command emits is captured by our own
 * {@code ResultDistributor}. That yields the same structured objects the HTTP API would serialise, minus the
 * parsing, and it works while every Arthas port is disabled.</p>
 *
 * <p>{@code watch}/{@code trace} keep running until they match {@code -n} times, so a command that never matches
 * would hang: callers must pass a timeout ({@link ArthasTasks}) and the runner interrupts the job when the thread
 * is interrupted.</p>
 */
public final class ArthasRunner {

    private final Object bootstrap;
    private final ClassLoader loader;
    private final Object sessionManager;
    private final Object commandManager;
    private final Object jobController;
    private final Object viewResolver;

    public ArthasRunner(Object bootstrap, ClassLoader loader) throws Exception {
        this.bootstrap = bootstrap;
        this.loader = loader;
        Class<?> bootstrapClass = loader.loadClass("com.taobao.arthas.core.server.ArthasBootstrap");
        this.sessionManager = bootstrapClass.getMethod("getSessionManager").invoke(bootstrap);
        this.viewResolver = bootstrapClass.getMethod("getResultViewResolver").invoke(bootstrap);
        Class<?> managerClass = loader.loadClass("com.taobao.arthas.core.shell.session.SessionManager");
        this.commandManager = managerClass.getMethod("getCommandManager").invoke(sessionManager);
        this.jobController = managerClass.getMethod("getJobController").invoke(sessionManager);
    }

    /** Reads {@code Implementation-Version} from the loaded jars; {@code unknown} when absent. */
    static String version(ClassLoader loader) {
        try {
            Class<?> banner = loader.loadClass("com.taobao.arthas.core.util.ArthasBanner");
            Object version = banner.getMethod("version").invoke(null);
            return version == null ? "unknown" : String.valueOf(version);
        } catch (Throwable ignored) {
            return "unknown";
        }
    }

    /**
     * Runs {@code command} and returns its results once the job ends, the timeout elapses or the thread is
     * interrupted.
     */
    public Map<String, Object> execute(String command, long timeoutMs, int maxChars) throws Exception {
        Class<?> tokensClass = loader.loadClass("com.taobao.arthas.core.shell.cli.CliTokens");
        List<?> tokens = (List<?>) tokensClass.getMethod("tokenize", String.class).invoke(null, command);
        if (tokens == null || tokens.isEmpty()) {
            throw new IllegalArgumentException("Empty command");
        }
        Collector collector = new Collector(maxChars);
        Object session = createSession();
        Object term = createTerm(collector);
        Object listener = Proxy.newProxyInstance(loader, new Class<?>[]{loader.loadClass("com.taobao.arthas.core.shell.system.JobListener")},
                new InvocationHandler() {
                    @Override
                    public Object invoke(Object proxy, Method method, Object[] args) {
                        Class<?> type = method.getReturnType();
                        if (type == void.class) {
                            return null;
                        }
                        if (type == boolean.class) {
                            return Boolean.FALSE;
                        }
                        if (type == int.class) {
                            return Integer.valueOf(0);
                        }
                        if (type == long.class) {
                            return Long.valueOf(0L);
                        }
                        return null;
                    }
                });
        Object job = jobController.getClass()
                .getMethod("createJob",
                        loader.loadClass("com.taobao.arthas.core.shell.system.impl.InternalCommandManager"),
                        List.class,
                        loader.loadClass("com.taobao.arthas.core.shell.session.Session"),
                        loader.loadClass("com.taobao.arthas.core.shell.system.JobListener"),
                        loader.loadClass("com.taobao.arthas.core.shell.term.Term"),
                        loader.loadClass("com.taobao.arthas.core.distribution.ResultDistributor"))
                .invoke(jobController, commandManager, tokens, session, listener, term, collectorProxy(collector));

        Method run = job.getClass().getMethod("run");
        run.invoke(job);

        String state = waitFor(job, timeoutMs);
        Map<String, Object> result = collector.describe();
        result.put("command", command);
        result.put("state", state);
        return result;
    }

    /** Waits for the job to terminate; returns SUCCEEDED, TIMED_OUT or CANCELLED. */
    private String waitFor(Object job, long timeoutMs) {
        long deadline = System.currentTimeMillis() + (timeoutMs <= 0 ? 30_000 : timeoutMs);
        Method status;
        Method interrupt;
        try {
            status = job.getClass().getMethod("status");
            interrupt = job.getClass().getMethod("interrupt");
        } catch (Exception e) {
            return "UNKNOWN";
        }
        try {
            while (System.currentTimeMillis() < deadline) {
                Object value = status.invoke(job);
                if ("TERMINATED".equals(String.valueOf(value))) {
                    return "SUCCEEDED";
                }
                if (Thread.currentThread().isInterrupted()) {
                    interrupt.invoke(job);
                    return "CANCELLED";
                }
                Thread.sleep(20);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            try {
                interrupt.invoke(job);
            } catch (Exception ignored) {
                // already gone
            }
            return "CANCELLED";
        } catch (Exception ignored) {
            return "UNKNOWN";
        }
        try {
            interrupt.invoke(job);
        } catch (Exception ignored) {
            // already gone
        }
        return "TIMED_OUT";
    }

    /** Wraps the collector as the {@code ResultDistributor} Arthas expects. */
    private Object collectorProxy(Collector collector) throws Exception {
        Class<?> distributor = loader.loadClass("com.taobao.arthas.core.distribution.ResultDistributor");
        return Proxy.newProxyInstance(loader, new Class<?>[]{distributor}, collector);
    }

    private Object createSession() throws Exception {
        Class<?> sessionClass = loader.loadClass("com.taobao.arthas.core.shell.session.Session");
        Object session = sessionManager.getClass().getMethod("createSession").invoke(sessionManager);
        Method put = sessionClass.getMethod("put", String.class, Object.class);
        put.invoke(session, sessionClass.getField("COMMAND_MANAGER").get(null), commandManager);
        Object instrumentation = bootstrap.getClass().getMethod("getInstrumentation").invoke(bootstrap);
        put.invoke(session, sessionClass.getField("INSTRUMENTATION").get(null), instrumentation);
        return session;
    }

    /** A Term whose writes land in the collector, so rendered text is available next to the result objects. */
    private Object createTerm(final Collector collector) throws Exception {
        Class<?> termClass = loader.loadClass("com.taobao.arthas.core.shell.term.Term");
        InvocationHandler handler = new InvocationHandler() {
            @Override
            public Object invoke(Object proxy, Method method, Object[] args) {
                String name = method.getName();
                if ("write".equals(name) || "echo".equals(name)) {
                    if (args != null && args.length > 0 && args[0] != null) {
                        collector.appendText(String.valueOf(args[0]));
                    }
                    return proxy;
                }
                if ("lastAccessedTime".equals(name)) {
                    return Long.valueOf(System.currentTimeMillis());
                }
                if ("toString".equals(name)) {
                    return "calcite-term";
                }
                if ("hashCode".equals(name)) {
                    return Integer.valueOf(System.identityHashCode(proxy));
                }
                if ("equals".equals(name)) {
                    return Boolean.valueOf(proxy == (args == null ? null : args[0]));
                }
                Class<?> type = method.getReturnType();
                if (type == void.class) {
                    return null;
                }
                if (type == boolean.class) {
                    return Boolean.FALSE;
                }
                if (type == int.class) {
                    return Integer.valueOf(0);
                }
                if (type == long.class) {
                    return Long.valueOf(0L);
                }
                if (method.getReturnType().isInstance(proxy)) {
                    return proxy;
                }
                return null;
            }
        };
        return Proxy.newProxyInstance(loader, new Class<?>[]{termClass}, handler);
    }

    /** Captures ResultModels and rendered text, both bounded. */
    private final class Collector implements InvocationHandler {

        private final int maxChars;
        private final List<Object> results = new ArrayList<Object>();
        private final StringBuilder text = new StringBuilder();
        private volatile boolean truncated;

        Collector(int maxChars) {
            this.maxChars = maxChars <= 0 ? 1 << 20 : maxChars;
        }

        synchronized void appendText(String chunk) {
            if (text.length() >= maxChars) {
                truncated = true;
                return;
            }
            int room = maxChars - text.length();
            text.append(chunk.length() <= room ? chunk : chunk.substring(0, room));
            if (chunk.length() > room) {
                truncated = true;
            }
        }

        synchronized void append(Object model) {
            if (results.size() >= 4096) {
                truncated = true;
                return;
            }
            results.add(describe(model));
        }

        /** Converts a ResultModel into plain JSON by reading its public getters. */
        private Object describe(Object model) {
            return describe(model, 0);
        }

        /**
         * Reads {@code model}'s getters into a map, recursing into nested result models.
         *
         * <p>Arthas models nest: {@code thread} reports {@code BusyThreadInfo} objects, {@code sc} a
         * {@code ClassInfo}. Without recursion those fields would arrive as {@code BusyThreadInfo@3305d8}
         * because {@link Json} falls back to {@code toString()}.</p>
         */
        private Object describe(Object model, int depth) {
            Map<String, Object> map = new LinkedHashMap<String, Object>();
            String type = model.getClass().getSimpleName();
            map.put("type", type.endsWith("Model") ? type.substring(0, type.length() - 5).toLowerCase() : type);
            for (Method method : model.getClass().getMethods()) {
                if (method.getParameterTypes().length != 0) {
                    continue;
                }
                String name = method.getName();
                if (name.equals("getClass") || name.equals("toString") || name.equals("hashCode")) {
                    continue;
                }
                String key;
                if (name.startsWith("get") && name.length() > 3) {
                    key = decapitalize(name.substring(3));
                } else if (name.startsWith("is") && name.length() > 2) {
                    key = decapitalize(name.substring(2));
                } else {
                    continue;
                }
                if (key.equals("jobId")) {
                    continue;
                }
                try {
                    Object value = method.invoke(model);
                    if (value != null) {
                        map.put(key, expand(value, depth));
                    }
                } catch (Throwable ignored) {
                    // a getter that needs state we do not have; skip it rather than fail the whole command
                }
            }
            return map;
        }

        /** Recursively expands values so nested Arthas models become plain maps. */
        private Object expand(Object value, int depth) {
            if (depth >= 6) {
                return String.valueOf(value);
            }
            if (value instanceof Map) {
                Map<String, Object> out = new LinkedHashMap<String, Object>();
                for (Map.Entry<?, ?> e : ((Map<?, ?>) value).entrySet()) {
                    out.put(String.valueOf(e.getKey()), e.getValue() == null ? null : expand(e.getValue(), depth + 1));
                }
                return out;
            }
            if (value instanceof Iterable) {
                List<Object> out = new ArrayList<Object>();
                for (Object item : (Iterable<?>) value) {
                    out.add(item == null ? null : expand(item, depth + 1));
                }
                return out;
            }
            if (value.getClass().isArray()) {
                List<Object> out = new ArrayList<Object>();
                int n = java.lang.reflect.Array.getLength(value);
                for (int i = 0; i < n; i++) {
                    Object item = java.lang.reflect.Array.get(value, i);
                    out.add(item == null ? null : expand(item, depth + 1));
                }
                return out;
            }
            if (value instanceof String || value instanceof Number || value instanceof Boolean
                    || value instanceof Character) {
                return value;
            }
            if (value instanceof Enum) {
                return ((Enum<?>) value).name();
            }
            Package pkg = value.getClass().getPackage();
            String packageName = pkg == null ? "" : pkg.getName();
            if (packageName.startsWith("com.taobao.arthas.") || packageName.startsWith("com.alibaba.")) {
                return describe(value, depth + 1);
            }
            return String.valueOf(value);
        }

        private String decapitalize(String value) {
            if (value.isEmpty()) {
                return value;
            }
            return Character.toLowerCase(value.charAt(0)) + value.substring(1);
        }

        synchronized Map<String, Object> describe() {
            Map<String, Object> map = new LinkedHashMap<String, Object>();
            map.put("results", new ArrayList<Object>(results));
            map.put("output", text.toString());
            map.put("truncated", Boolean.valueOf(truncated));
            return map;
        }

        @Override
        public Object invoke(Object proxy, Method method, Object[] args) {
            String name = method.getName();
            if ("appendResult".equals(name)) {
                if (args != null && args.length > 0 && args[0] != null) {
                    append(args[0]);
                    render(args[0]);
                }
                return null;
            }
            if ("close".equals(name)) {
                return null;
            }
            if ("toString".equals(name)) {
                return "calcite-collector";
            }
            if ("hashCode".equals(name)) {
                return Integer.valueOf(System.identityHashCode(proxy));
            }
            if ("equals".equals(name)) {
                return Boolean.valueOf(proxy == (args == null ? null : args[0]));
            }
            return null;
        }

        /**
         * Collects the free-form text a model carries next to its structured fields.
         *
         * <p>{@code jad} puts the decompiled source in {@code source}, {@code tt}/{@code watch} sometimes add a
         * message; the console renders those through a {@code CommandProcess}, which only exists for a real shell
         * session. Reading the model's own text fields gives the same content without one.</p>
         */
        private void render(Object model) {
            for (String getter : new String[]{"getSource", "getContent", "getMessage"}) {
                try {
                    Object value = model.getClass().getMethod(getter).invoke(model);
                    if (value instanceof String && !((String) value).isEmpty()) {
                        appendText((String) value);
                        appendText("\n");
                    }
                } catch (Throwable ignored) {
                    // the model does not carry this field
                }
            }
        }
    }
}
