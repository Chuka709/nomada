package mn.nomada.gateway.pipeline;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.HexFormat;
import java.util.List;
import java.util.Objects;
import mn.nomada.gateway.Main;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.schemas.device.v1.DeviceRegistryEntry;

/** Тестийн туслах: Teltonika-гийн бодит пакет (Traccar-ийн тест), нэвтрэлт, бүртгэл. */
final class Teltonika {

  static final String IMEI = "356307042441013";
  static final String TENANT = "00000000-0000-7000-8000-000000000001";
  static final String UNIT = "00000000-0000-7000-8000-0000000000aa";

  private Teltonika() {}

  static byte[] login(String imei) {
    byte[] id = imei.getBytes(StandardCharsets.US_ASCII);
    return ByteBuffer.allocate(2 + id.length).putShort((short) id.length).put(id).array();
  }

  /** Traccar-ийн TeltonikaProtocolDecoderTest-ийн TCP пакетууд (preamble-ээс CRC хүртэл). */
  static List<byte[]> vectors() throws IOException {
    try (BufferedReader reader =
        new BufferedReader(
            new InputStreamReader(
                Objects.requireNonNull(
                    Teltonika.class.getResourceAsStream("/teltonika/traccar-tcp-vectors.txt")),
                StandardCharsets.US_ASCII))) {
      return reader
          .lines()
          .map(String::trim)
          .filter(l -> !l.isEmpty() && !l.startsWith("#"))
          .map(HexFormat.of()::parseHex)
          .toList();
    }
  }

  /** CRC-16/ARC (IBM) — gateway-ийн Traccar-ийн Checksum-аас үл хамааран тестэд. */
  static int crc16Arc(byte[] data, int offset, int length) {
    int crc = 0;
    for (int i = offset; i < offset + length; i++) {
      crc ^= data[i] & 0xFF;
      for (int bit = 0; bit < 8; bit++) {
        crc = (crc & 1) != 0 ? (crc >>> 1) ^ 0xA001 : crc >>> 1;
      }
    }
    return crc;
  }

  /** Пакетын бичлэгийн тоо (codec-ийн дараах байт). */
  static int recordCount(byte[] frame) {
    return frame[9] & 0xFF;
  }

  static void register(DeviceRegistry registry, String imei, boolean active, long version) {
    registry.apply(
        imei,
        DeviceRegistryEntry.newBuilder()
            .setDeviceIdentifier(imei)
            .setTenantId(TENANT)
            .setUnitId(UNIT)
            .setProtocol("teltonika")
            .setActive(active)
            .setVersion(version)
            .build());
  }

  static Messages messages() {
    return new Messages("dc1", "test", Main.DECODER_VERSION);
  }
}
