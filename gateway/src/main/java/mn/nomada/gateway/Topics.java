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

  /** Retention 7 хоног. Түлхүүр: device_identifier. {@code nomada.device.v1.DeviceCommand}. */
  public static final String DEVICE_COMMANDS = "device.commands";

  /**
   * Retention 7 хоног. Түлхүүр: device_identifier. {@code nomada.device.v1.DeviceCommandResult}.
   */
  public static final String DEVICE_COMMAND_RESULTS = "device.command.results";

  /** Retention 7 хоног. Түлхүүр: unit_id. {@code nomada.device.v1.DeviceConnection} (ADR-0046). */
  public static final String DEVICE_CONNECTIONS = "device.connections";

  private Topics() {}
}
