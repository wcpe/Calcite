package calcite.probe;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.io.StringReader;

import org.junit.jupiter.api.Test;

/** Covers lazy member resolution through the official-name lookup used by Arthas diagnostics. */
class MappingsArthasTest {

    @Test
    void byNamedResolvesLazyMethods() throws Exception {
        Mappings mappings = Mappings.parse(new StringReader(String.join("\n",
                "net.example.Thing -> a:",
                "    10:12:void tick(java.lang.String) -> b",
                "")));

        Mappings.ClassEntry entry = mappings.byNamed("net.example.Thing");

        assertEquals(1, entry.methods("tick").size());
        assertEquals("b", entry.methods("tick").get(0).runtimeName);
    }
}
