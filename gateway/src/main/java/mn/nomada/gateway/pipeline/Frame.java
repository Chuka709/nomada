package mn.nomada.gateway.pipeline;

import java.time.Instant;

/**
 * Нэг фреймийн түүхий байт ба хүлээн авсан мэдээлэл (RawPacket-ийн суурь). {@code payload}-ыг
 * харьцуулахгүй, өөрчлөхгүй — зөвхөн RawPacket руу хуулна.
 */
@SuppressWarnings("ArrayRecordComponent")
record Frame(
    byte[] payload,
    Instant receivedAt,
    long receivedNanos,
    String packetId,
    String traceId,
    String remoteAddress) {}
