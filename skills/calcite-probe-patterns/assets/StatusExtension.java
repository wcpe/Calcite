package example.calcite;

import java.util.LinkedHashMap;
import java.util.Map;

import calcite.probe.api.Calcite;
import calcite.probe.api.CalciteException;
import calcite.probe.api.CalciteExtension;

public final class StatusExtension implements CalciteExtension {
    @Override
    public String id() {
        return "sample";
    }

    @Override
    public void init(Calcite calcite) {
        calcite.command("environment", "Report client version and headless mode", null, args -> {
            Map<String, Object> result = new LinkedHashMap<String, Object>();
            result.put("version", calcite.minecraftVersion());
            result.put("headless", calcite.headless());
            return result;
        });
        calcite.command("screen", "Read the current screen and emit an observation", null, args -> {
            Map<String, Object> result = calcite.onGameThread(() -> {
                Object minecraft = calcite.minecraft();
                if (minecraft == null) {
                    throw new CalciteException("not_ready", "Minecraft is not ready");
                }
                Object screen = calcite.ref().get(minecraft, "screen");
                Map<String, Object> snapshot = new LinkedHashMap<String, Object>();
                snapshot.put("screen", screen == null ? null : calcite.ref().named(screen.getClass()));
                return snapshot;
            }, 5000);
            calcite.emit("observed", result);
            return result;
        });
    }
}
