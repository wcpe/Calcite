package calcite.probe;

import static org.junit.jupiter.api.Assertions.assertEquals;

import java.nio.file.Files;

import org.junit.jupiter.api.Test;

import calcite.probe.arthas.ArthasRuntime;
import calcite.probe.arthas.ArthasTasks;

/** Ensures stopping Arthas allows a later start to submit diagnostic tasks again. */
class ArthasTasksTest {

    @Test
    void taskPoolsReopenAfterShutdown() throws Exception {
        ArthasTasks tasks = new ArthasTasks(new ArthasRuntime(Files.createTempDirectory("calcite-arthas-").toFile()));
        try {
            assertEquals(ArthasTasks.FAILED, tasks.status(tasks.submit("version", 1_000), 2_000).get("state"));
            tasks.shutdown();
            assertEquals(ArthasTasks.FAILED, tasks.status(tasks.submit("version", 1_000), 2_000).get("state"));
        } finally {
            tasks.shutdown();
        }
    }
}
