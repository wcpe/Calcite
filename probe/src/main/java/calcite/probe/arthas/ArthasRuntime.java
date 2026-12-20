package calcite.probe.arthas;

import java.io.File;
import java.lang.instrument.Instrumentation;
import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Runs Arthas inside the game's own JVM, with no listening socket of any kind.
 *
 * <p>The probe is already a java agent ({@code premain}), so the {@link Instrumentation} Arthas needs is the very
 * object this JVM handed us. That removes everything the standalone {@code arthas-boot} flow exists for: no child
 * process, no {@code VirtualMachine.attach}, no telnet/HTTP port, and no JDK 8 {@code tools.jar} requirement.</p>
 *
 * <p>Verified configuration: {@code telnetPort=-1}, {@code httpPort=-1}, {@code mcpEndpoint=""} and an empty
 * tunnel server. Arthas then logs "skip bind telnet server" and "skip bind http server" and starts no listener, so
 * the only way in is {@link ArthasRunner}, in-process.</p>
 */
public final class ArthasRuntime {

    /** Jars taken from the downloaded runtime; both must sit in the same directory. */
    public static final String[] REQUIRED_JARS = {"arthas-core.jar", "arthas-spy.jar"};

    private static final String BOOTSTRAP = "com.taobao.arthas.core.server.ArthasBootstrap";

    private final File dir;
    private ArthasIsolatedLoader loader;
    private Object bootstrap;
    private ArthasRunner runner;

    public ArthasRuntime(File dir) {
        this.dir = dir;
    }

    /** True when the downloaded runtime directory looks complete. */
    public static boolean isUsable(File dir) {
        if (dir == null || !dir.isDirectory()) {
            return false;
        }
        for (String name : REQUIRED_JARS) {
            if (!new File(dir, name).isFile()) {
                return false;
            }
        }
        // ArthasBootstrap.initSpy() reads its logging configuration from the same directory
        return new File(dir, "logback.xml").isFile();
    }

    synchronized boolean running() {
        return bootstrap != null;
    }

    /** The command runner, or null when Arthas has not been started. */
    public synchronized ArthasRunner runner() {
        return runner;
    }

    /** Version reported by the loaded jars, or null when not started. */
    synchronized String version() {
        return bootstrap == null ? null : ArthasRunner.version(loader);
    }

    /**
     * Boots Arthas with every transport disabled and returns the runner that executes commands in memory.
     *
     * <p>Start-up takes about a second and must not run on the render thread.</p>
     */
    public synchronized ArthasRunner start(Instrumentation instrumentation) throws Exception {
        if (runner != null) {
            return runner;
        }
        if (instrumentation == null) {
            throw new IllegalStateException("The probe has no Instrumentation (was it loaded as a java agent?)");
        }
        loader = ArthasIsolatedLoader.open(dir);
        Class<?> bootstrapClass = loader.loadClass(BOOTSTRAP);
        Object instance = bootstrapClass
                .getMethod("getInstance", Instrumentation.class, Map.class)
                .invoke(null, instrumentation, configuration());
        bootstrap = instance;
        runner = new ArthasRunner(instance, loader);
        return runner;
    }

    /**
     * The settings that keep Arthas entirely silent.
     *
     * <p>Ports are negative so the server skips binding, and {@code mcpEndpoint} is blank because Arthas 4 enables
     * its own MCP server on the HTTP port by default; Calcite exposes its own MCP surface and must stay the only
     * one listening.</p>
     */
    static Map<String, String> configuration() {
        Map<String, String> config = new LinkedHashMap<String, String>();
        config.put("arthas.telnetPort", "-1");
        config.put("arthas.httpPort", "-1");
        config.put("arthas.mcpEndpoint", "");
        config.put("arthas.tunnelServer", "");
        config.put("arthas.sessionTimeout", "3600");
        return config;
    }

    /**
     * Undoes every enhancement, tears the bootstrap down and drops the isolated loader.
     *
     * <p>The order matters: retransformed classes call back into Arthas from inside the game's methods, so the
     * runtime must be reset while its classes are still loaded. Closing the loader first makes the next game tick
     * fail with a {@link NoClassDefFoundError}.</p>
     */
    public synchronized void stop() {
        runner = null;
        Object instance = bootstrap;
        bootstrap = null;
        if (instance != null) {
            invokeQuietly(instance, "reset");
            invokeQuietly(instance, "destroy");
        }
        ArthasIsolatedLoader current = loader;
        loader = null;
        if (current != null) {
            try {
                current.close();
            } catch (Exception ignored) {
                // the loader's jars are not locked on Windows once the JARs were closed
            }
        }
    }

    private static void invokeQuietly(Object target, String method) {
        try {
            Method m = target.getClass().getMethod(method);
            m.invoke(target);
        } catch (Throwable ignored) {
            // a half-initialised bootstrap may not have these methods; nothing else can be done here
        }
    }
}
