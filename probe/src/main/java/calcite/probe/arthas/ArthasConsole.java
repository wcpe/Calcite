package calcite.probe.arthas;

import calcite.probe.ProbeException;
import calcite.probe.Ops;
import calcite.probe.Args;
import calcite.probe.Mappings;

import java.io.File;
import java.lang.instrument.Instrumentation;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Supplier;

/**
 * The {@code arthas.*} operations: a diagnostic console for the JVM the game is running in.
 *
 * <p>Registered as an {@link Ops.Module} so it works as soon as the probe is connected, before any game class is
 * touched. Arthas itself starts lazily on the first command, because booting it costs about a second and allocates a
 * second class loader.</p>
 */
public final class ArthasConsole implements Ops.Module {

    private final File dir;
    private final Instrumentation instrumentation;
    private final Supplier<Mappings> names;
    private final ArthasRuntime runtime;
    private final ArthasTasks tasks;

    public ArthasConsole(File dir, Instrumentation instrumentation) {
        this(dir, instrumentation, null);
    }

    public ArthasConsole(File dir, Instrumentation instrumentation, Supplier<Mappings> names) {
        this.dir = dir;
        this.instrumentation = instrumentation;
        this.names = names;
        this.runtime = new ArthasRuntime(dir);
        this.tasks = new ArthasTasks(runtime);
    }

    /** Whether a complete runtime is present; it may still be unstarted. */
    public boolean installed() {
        return ArthasRuntime.isUsable(dir);
    }

    @Override
    public void register(Ops ops) {
        ops.add("arthas.status", a -> status());
        ops.add("arthas.start", a -> {
            ensureStarted();
            return status();
        });
        ops.add("arthas.stop", a -> {
            shutdown();
            return status();
        });
        ops.add("arthas.exec", a -> {
            ensureStarted();
            String command = a.str("command", "").trim();
            if (command.isEmpty()) {
                throw new ProbeException("bad_request", "Give a command to run");
            }
            return tasks.status(tasks.submit(command, a.millis("timeoutMs", 30_000)), a.millis("waitMs", 0));
        });
        ops.add("arthas.ognl", a -> {
            ensureStarted();
            String expression = a.str("expression", "").trim();
            if (expression.isEmpty()) {
                throw new ProbeException("bad_request", "Give an OGNL expression");
            }
            String command = "ognl " + quote(expression);
            Map<String, Object> result = tasks.status(tasks.submit(command, a.millis("timeoutMs", 30_000)), a.millis("waitMs", 0));
            result.put("command", command);
            return result;
        });
        ops.add("arthas.watch", a -> observe(a, "watch"));
        ops.add("arthas.trace", a -> observe(a, "trace"));
        ops.add("arthas.stack", a -> observe(a, "stack"));
        ops.add("arthas.monitor", a -> observe(a, "monitor"));
        ops.add("arthas.tt", a -> observe(a, "tt"));
        ops.add("arthas.task", a -> tasks.status(requireTask(a), a.millis("waitMs", 0)));
        ops.add("arthas.output", a -> tasks.output(requireTask(a), a.integer("offset", 0)));
        ops.add("arthas.cancel", a -> tasks.cancel(requireTask(a)));
        ops.add("arthas.tasks", a -> tasks.list());
        ops.add("arthas.mapped", a -> mapped(a.str("className", "").trim(), a.str("methodName", "").trim(), a.integer("limit", 20)));
    }

    /**
     * Translates official names into the names the game actually runs with.
     *
     * <p>The vanilla client is obfuscated, so {@code net.minecraft.client.Minecraft} does not exist at runtime and
     * every Arthas command has to name {@code gfj} instead. Without this lookup each diagnostic means opening the
     * mapping file by hand.</p>
     *
     * <p>With a class and no method it answers the runtime class name; with both it answers the runtime method
     * names. A class name that does not resolve is treated as a fragment and matched against every known class, so
     * a half-remembered name still leads somewhere.</p>
     */
    private Map<String, Object> mapped(String className, String methodName, int limit) {
        Map<String, Object> out = new LinkedHashMap<String, Object>();
        Mappings table = names == null ? null : names.get();
        if (table == null) {
            out.put("resolved", Boolean.FALSE);
            out.put("message", "No name table yet: the game class has not loaded, or this version needs no mapping");
            return out;
        }
        out.put("obfuscated", Boolean.valueOf(!table.isIdentity()));
        if (className.isEmpty()) {
            out.put("resolved", Boolean.FALSE);
            out.put("message", "Give a class name (official, e.g. net.minecraft.client.Minecraft) or a fragment");
            return out;
        }
        if (table.isIdentity()) {
            out.put("resolved", Boolean.TRUE);
            out.put("className", className);
            out.put("runtimeClass", className);
            out.put("message", "This version runs unobfuscated: official names are the runtime names");
            if (!methodName.isEmpty()) {
                out.put("methodName", methodName);
                out.put("runtimeMethods", Collections.singletonList(methodName));
            }
            return out;
        }
        Mappings.ClassEntry entry = table.byNamed(className);
        if (entry == null) {
            List<String> matches = table.search(className, Math.max(1, limit));
            out.put("resolved", Boolean.FALSE);
            out.put("matches", matches);
            out.put("message", matches.isEmpty()
                    ? "No class matches \"" + className + "\" in the name table"
                    : "No exact class \"" + className + "\"; did you mean one of the matches?");
            return out;
        }
        out.put("resolved", Boolean.TRUE);
        out.put("className", entry.named);
        out.put("runtimeClass", entry.runtime);
        if (methodName.isEmpty()) {
            return out;
        }
        List<Mappings.MethodEntry> methods = entry.methods(methodName);
        List<Map<String, Object>> shaped = new ArrayList<Map<String, Object>>();
        for (Mappings.MethodEntry method : methods) {
            Map<String, Object> one = new LinkedHashMap<String, Object>();
            one.put("runtimeName", method.runtimeName);
            one.put("params", paramList(method.paramTypes));
            shaped.add(one);
        }
        out.put("methodName", methodName);
        out.put("runtimeMethods", shaped);
        if (shaped.isEmpty()) {
            out.put("message", "No method \"" + methodName + "\" in " + entry.named + "; try arthas sm " + entry.runtime);
        } else if (shaped.size() > 1) {
            out.put("message", "Several overloads: Arthas matches on the name alone, so any of these works");
        }
        return out;
    }

    private static List<String> paramList(String[] types) {
        List<String> list = new ArrayList<String>();
        if (types != null) {
            for (String type : types) {
                list.add(type);
            }
        }
        return list;
    }

    /** Builds a {@code watch}/{@code trace}/... command line and submits it. */
    private Map<String, Object> observe(Args a, String command) {
        ensureStarted();
        String className = a.str("className", "").trim();
        if (className.isEmpty()) {
            throw new ProbeException("bad_request", "Give a className");
        }
        StringBuilder line = new StringBuilder(command).append(' ').append(className);
        String methodName = a.str("methodName", "").trim();
        if (!methodName.isEmpty()) {
            line.append(' ').append(methodName);
        }
        String expression = a.str("expression", "").trim();
        if (!expression.isEmpty()) {
            line.append(' ').append(quote(expression));
        }
        // without -n these commands keep running until the timeout even when the method never matches
        line.append(" -n ").append(Math.max(1, a.integer("maxMatches", 1)));
        if (a.has("expandLevel")) {
            line.append(" -x ").append(Math.max(1, a.integer("expandLevel", 1)));
        }
        String command0 = line.toString();
        Map<String, Object> result = tasks.status(tasks.submit(command0, a.millis("timeoutMs", 30_000)), a.millis("waitMs", 0));
        result.put("command", command0);
        return result;
    }

    /** Wraps {@code value} in single quotes, escaping the ones inside. */
    private static String quote(String value) {
        return "'" + value.replace("'", "\\'") + "'";
    }

    private static String requireTask(Args a) {
        String id = a.str("taskId", "").trim();
        if (id.isEmpty()) {
            throw new ProbeException("bad_request", "Give a taskId (from arthas.exec)");
        }
        return id;
    }

    private void start() throws Exception {
        if (runtime.running()) {
            return;
        }
        if (!installed()) {
            throw new ProbeException("not_ready",
                    "The Arthas runtime is not installed in " + (dir == null ? "?" : dir.getAbsolutePath())
                            + "; enable it with the arthas option or launch with --arthas to install it");
        }
        if (instrumentation == null) {
            throw new ProbeException("not_ready", "The probe has no Instrumentation; restart the client");
        }
        runtime.start(instrumentation);
    }

    /** {@link #start()} for use inside an {@link Ops.Op}, which may throw anything. */
    private void ensureStarted() {
        try {
            start();
        } catch (ProbeException e) {
            throw e;
        } catch (Exception e) {
            throw new ProbeException("arthas_failed", "Cannot start Arthas: " + ArthasTasks.message(e));
        }
    }

    /** Stops running tasks and tears the runtime down; safe to call when nothing started. */
    public void shutdown() {
        tasks.shutdown();
        runtime.stop();
    }

    private Map<String, Object> status() {
        Map<String, Object> map = new LinkedHashMap<String, Object>();
        map.put("installed", Boolean.valueOf(installed()));
        map.put("running", Boolean.valueOf(runtime.running()));
        map.put("version", runtime.version());
        map.put("dir", dir == null ? null : dir.getAbsolutePath());
        // no transport is ever started: telnet, http and Arthas' own MCP server all stay off
        map.put("telnetPort", Integer.valueOf(-1));
        map.put("httpPort", Integer.valueOf(-1));
        map.put("mcp", Boolean.FALSE);
        List<Map<String, Object>> active = new ArrayList<Map<String, Object>>();
        for (Map<String, Object> task : tasks.list()) {
            Object state = task.get("state");
            if (ArthasTasks.QUEUED.equals(state) || ArthasTasks.RUNNING.equals(state)) {
                active.add(task);
            }
        }
        map.put("activeTasks", active);
        return map;
    }
}
