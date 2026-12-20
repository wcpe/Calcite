package calcite.probe.arthas;

import java.io.File;
import java.lang.reflect.Method;
import java.net.URL;
import java.net.URLClassLoader;
import java.util.ArrayList;
import java.util.List;

/**
 * Loads the Arthas runtime in its own class loader so it cannot collide with the game's libraries.
 *
 * <p>Minecraft, Fabric, Forge and NeoForge already ship their own ASM, Guava and Netty, and Arthas bundles
 * repackaged copies of exactly those. Sharing one loader makes the first-loaded copy win, which breaks either the
 * game or Arthas in ways that are hard to diagnose. The parent is therefore set to the platform loader
 * ({@code systemClassLoader.parent}) so only the JDK is shared, and every Arthas class comes from the jars this
 * loader was built with.</p>
 *
 * <p>Isolating also means the upstream Telnet, HTTP and MCP transports are never started: nothing here calls their
 * bootstrap, and {@link ArthasRuntime} additionally disables every port.</p>
 */
public final class ArthasIsolatedLoader extends URLClassLoader {

    static {
        registerAsParallelCapable();
    }

    private final List<String> jars;

    private ArthasIsolatedLoader(URL[] urls, ClassLoader parent, List<String> jars) {
        super(urls, parent);
        this.jars = jars;
    }

    /** Builds a loader over {@code dir} (which must hold {@code arthas-core.jar} and {@code arthas-spy.jar}). */
    public static ArthasIsolatedLoader open(File dir) throws Exception {
        List<URL> urls = new ArrayList<URL>();
        List<String> names = new ArrayList<String>();
        for (String name : ArthasRuntime.REQUIRED_JARS) {
            File jar = new File(dir, name);
            if (!jar.isFile()) {
                throw new IllegalStateException("Arthas runtime is missing " + name + " in " + dir);
            }
            urls.add(jar.toURI().toURL());
            names.add(name);
        }
        ClassLoader platform = ClassLoader.getSystemClassLoader() == null
                ? null
                : ClassLoader.getSystemClassLoader().getParent();
        return new ArthasIsolatedLoader(urls.toArray(new URL[0]), platform, names);
    }

    /** The jars this loader reads from, for diagnostics. */
    List<String> jars() {
        return new ArrayList<String>(jars);
    }

    /**
     * Adds {@code arthas-spy.jar} to the bootstrap class loader, as Arthas requires: instrumented classes call into
     * {@code java.arthas.SpyAPI}, which only visible from the bootstrap loader.
     *
     * <p>Only available on JDK 6+, and only through reflection because the probe compiles for Java 8 where the method
     * exists but {@code Instrumentation} may be a stub; a missing method means the platform is too old for Arthas.</p>
     */
    static void appendSpyToBootstrap(Object instrumentation, File spyJar) throws Exception {
        Method append = instrumentation.getClass().getMethod("appendToBootstrapClassLoaderSearch", java.util.jar.JarFile.class);
        append.invoke(instrumentation, new java.util.jar.JarFile(spyJar));
    }
}
