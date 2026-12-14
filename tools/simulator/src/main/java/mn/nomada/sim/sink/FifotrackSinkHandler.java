package mn.nomada.sim.sink;

import mn.nomada.sim.fifotrack.FifotrackCodec;
import mn.nomada.sim.proto.MalformedPacketException;
import org.jspecify.annotations.Nullable;

/**
 * Fifotrack сервер тал (Traccar-ийн зан төлөв): XOR checksum, урт, координатыг шалгаад {@code
 * A01}-г тоолно (хариугүй), {@code A03}-д index-ээр хариулна. Нэг холболтод өөр IMEI, дэмжээгүй
 * команд, буруу мессеж → холболтыг хаана.
 */
final class FifotrackSinkHandler extends TextSinkHandler {
  private @Nullable String imei;

  FifotrackSinkHandler(SinkStats stats) {
    super(stats, '\n', false, FifotrackCodec.MAX_MESSAGE);
  }

  @Override
  protected @Nullable String handle(String message) {
    FifotrackCodec.Message m = FifotrackCodec.read(message);
    switch (m.command()) {
      case "A01" -> FifotrackCodec.checkA01(m);
      case "A03" -> FifotrackCodec.checkA03(m);
      default -> throw new MalformedPacketException("Fifotrack: дэмжээгүй " + m.command());
    }
    if (imei == null) {
      imei = m.imei();
      stats.logins.increment();
    } else if (!imei.equals(m.imei())) {
      throw new MalformedPacketException("Fifotrack: нэг холболтод өөр IMEI");
    }
    stats.packets.increment();
    stats.records.increment();
    return m.command().equals("A03")
        ? FifotrackCodec.a03Ack(m.imei(), m.index(), System.currentTimeMillis())
        : null;
  }
}
