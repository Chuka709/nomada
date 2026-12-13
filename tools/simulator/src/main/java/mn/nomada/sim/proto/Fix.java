package mn.nomada.sim.proto;

/**
 * Протоколоос үл хамаарах нэг байршлын бичлэг. Протокол бүр өөрийн хэлбэрт хувиргана.
 *
 * @param timeMs төхөөрөмжийн цаг (UTC, эпохоос мс)
 * @param heading 0–359°, хойд = 0
 * @param odometerMeters нийт гүйлт
 */
public record Fix(
    long timeMs,
    double lat,
    double lon,
    int altitude,
    int heading,
    int speedKmh,
    int satellites,
    boolean ignition,
    int voltageMv,
    long odometerMeters,
    int gsmSignal) {}
