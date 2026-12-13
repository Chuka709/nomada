package mn.nomada.gateway;

/** Kafka topic-ууд (schemas/README.md, scripts/dev/seed.sh). */
public final class Topics {

  /** Түлхүүр: unit_id. {@code nomada.telemetry.v1.RawPacket}. */
  public static final String RAW_PACKETS = "raw.packets";

  /** Түлхүүр: unit_id. {@code nomada.telemetry.v1.TelemetryRecord}. */
  public static final String TELEMETRY_DECODED = "telemetry.decoded";

  /** Түлхүүр: device_identifier. {@code nomada.telemetry.v1.UndecodedPacket}. */
  public static final String RAW_UNDECODED = "raw.undecoded";

  /** Compacted. Түлхүүр: device_identifier. {@code nomada.device.v1.DeviceRegistryEntry}. */
  public static final String DEVICE_REGISTRY = "device.registry";

  private Topics() {}
}
