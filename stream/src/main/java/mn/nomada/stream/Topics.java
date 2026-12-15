package mn.nomada.stream;

/** Kafka topic-ууд (scripts/dev/seed.sh үүсгэнэ). Түлхүүр = unit_id. */
public final class Topics {

  /** Gateway-ийн decode хийсэн бичлэг ({@code nomada.telemetry.v1.TelemetryRecord}). */
  public static final String TELEMETRY_DECODED = "telemetry.decoded";

  /**
   * Давхардал арилгасан бичлэг (ижил {@code TelemetryRecord}). Sink-ууд (ClickHouse,
   * Valkey/Centrifugo) болон дараагийн боловсруулалт (шүүлтүүр, аялал, геозон) эндээс уншина.
   */
  public static final String TELEMETRY_CLEAN = "telemetry.clean";

  /**
   * Машин → бүлгүүд + өвөг ({@code nomada.unit.v1.UnitGroups}, compacted; outbox relay бичнэ,
   * ADR-0011). Бүлгийн бодит цагийн суваг.
   */
  public static final String UNIT_GROUPS = "unit.groups";

  private Topics() {}
}
