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

  /**
   * Stream-ийн алгассан мессеж (docs/12): эх байт, эх түлхүүр; шалтгаан, эх topic/partition/offset
   * нь header-т ({@link mn.nomada.stream.dlq.Dlq}).
   */
  public static final String STREAM_DLQ = "stream.dlq";

  /**
   * Gateway-ийн түүхий пакет ({@code nomada.telemetry.v1.RawPacket}) — ClickHouse raw_packets
   * (M08).
   */
  public static final String RAW_PACKETS = "raw.packets";

  /**
   * Decode хийгдээгүй пакет ({@code nomada.telemetry.v1.UndecodedPacket}, түлхүүр = танигч) —
   * ClickHouse undecoded_packets (M08 «Танигдаагүй төхөөрөмж», docs/12).
   */
  public static final String RAW_UNDECODED = "raw.undecoded";

  /**
   * GPRS командын үр дүн ({@code nomada.device.v1.DeviceCommandResult}, түлхүүр = IMEI; gateway
   * бичнэ, ADR-0015) — PostgreSQL {@code device_commands}-ийн төлөв.
   */
  public static final String DEVICE_COMMAND_RESULTS = "device.command.results";

  /**
   * Төхөөрөмжийн холболт ({@code nomada.device.v1.DeviceConnection}, түлхүүр = unit_id; gateway
   * бичнэ, ADR-0046) — ClickHouse device_connections.
   */
  public static final String DEVICE_CONNECTIONS = "device.connections";

  /**
   * Машины мэдрэгчийн тохиргоо ({@code nomada.unit.v1.UnitSensor}, түлхүүр = sensor_id, compacted;
   * ADR-0025).
   */
  public static final String UNIT_SENSORS = "unit.sensors";

  /** Идэвхтэй дүрэм ({@code nomada.alert.v1.AlertRule}, түлхүүр = rule_id, compacted; ADR-0019). */
  public static final String ALERT_RULES = "alert.rules";

  /** Геозоны хэлбэр ({@code nomada.alert.v1.Geofence}, түлхүүр = geofence_id, compacted). */
  public static final String GEOFENCES = "geofences";

  /** Анхааруулга эхэлсэн, дууссан ({@code nomada.alert.v1.AlertEvent}, түлхүүр = unit_id). */
  public static final String ALERT_EVENTS = "alert.events";

  /**
   * Явж буй маршрутын цэгүүд ({@code nomada.route.v1.RouteStops}, түлхүүр = route_id, compacted;
   * ADR-0021).
   */
  public static final String ROUTE_STOPS = "route.stops";

  /** Цэгт ирсэн, явсан ({@code nomada.route.v1.RouteEvent}, түлхүүр = unit_id). */
  public static final String ROUTE_EVENTS = "route.events";

  private Topics() {}
}
