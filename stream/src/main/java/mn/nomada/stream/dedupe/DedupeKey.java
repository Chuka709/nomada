package mn.nomada.stream.dedupe;

import com.google.protobuf.CodedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import mn.nomada.schemas.telemetry.v1.TelemetryRecord;

/**
 * Давхардлын түлхүүр (docs/12): {@code unit_id | device_time | hash(агуулга)}. Дахин илгээлт (ACK
 * алдагдсан) болон хоёр DC-д ирсэн хуулбар шинэ {@code packet_id}, {@code server_time}, {@code
 * trace_id}-тэй ирдэг тул тэдгээрийг (ба {@code server_time}-аас хамаардаг статусыг) хэшээс хасна.
 */
public final class DedupeKey {

  private DedupeKey() {}

  public static String of(TelemetryRecord record) {
    return record.getUnitId()
        + '|'
        + record.getDeviceTime().getSeconds()
        + '.'
        + record.getDeviceTime().getNanos()
        + '|'
        + HexFormat.of().toHexDigits(contentHash(record));
  }

  /**
   * Агуулгын хэш (SHA-256-ийн эхний 8 байт, big-endian). ClickHouse {@code positions.dedupe_hash}
   * (ADR-0010) — алгоритмыг өөрчилбөл хуучин/шинэ хуулбар нэгтгэгдэхгүй. Stream-ийн тавьдаг {@code
   * quality}-г хасна: цонхноос хожуу ирсэн хуулбар өөр чанартай байж болно.
   */
  public static long contentHash(TelemetryRecord record) {
    TelemetryRecord content =
        record.toBuilder()
            .clearPacketId()
            .clearRecordIndex()
            .clearServerTime()
            .clearTraceId()
            .clearDeviceTimeStatus()
            .clearQuality()
            .build();
    return ByteBuffer.wrap(sha256(deterministic(content))).getLong();
  }

  /** map талбарын дарааллыг тогтмол болгоно — эс бөгөөс ижил бичлэг өөр хэштэй болно. */
  private static byte[] deterministic(TelemetryRecord record) {
    ByteArrayOutputStream bytes = new ByteArrayOutputStream(record.getSerializedSize());
    CodedOutputStream out = CodedOutputStream.newInstance(bytes);
    out.useDeterministicSerialization();
    try {
      record.writeTo(out);
      out.flush();
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    return bytes.toByteArray();
  }

  private static byte[] sha256(byte[] data) {
    try {
      return MessageDigest.getInstance("SHA-256").digest(data);
    } catch (NoSuchAlgorithmException e) {
      throw new IllegalStateException(e);
    }
  }
}
