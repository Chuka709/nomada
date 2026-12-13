package mn.nomada.sim.sink;

import mn.nomada.sim.h02.H02Codec;
import mn.nomada.sim.proto.MalformedPacketException;
import org.jspecify.annotations.Nullable;

/**
 * H02 сервер тал: {@code V1} байршлыг шалгаж тоолно (хариугүй — Traccar-ийн анхдагч); heartbeat
 * ({@code V0}, {@code HTBT}) → мессежийн эхний хэсэг + {@code #}. Нэвтрэлт байхгүй тул холболтын
 * анхны байршил = төхөөрөмж танигдсан. Нэг холболтод өөр ID, бусад төрөл, буруу талбар → холболтыг
 * хаана.
 */
final class H02SinkHandler extends TextSinkHandler {
  private @Nullable String id;

  H02SinkHandler(SinkStats stats) {
    super(stats, '#', true, H02Codec.MAX_MESSAGE);
  }

  @Override
  protected @Nullable String handle(String message) {
    String type = H02Codec.type(message);
    if (type.equals("V0") || type.equals("HTBT")) {
      int typeEnd = message.indexOf(type) + type.length();
      return message.substring(0, typeEnd) + "#";
    }
    if (!type.equals("V1")) {
      throw new MalformedPacketException("H02: дэмжээгүй төрөл " + type);
    }
    H02Codec.Location l = H02Codec.parse(message);
    if (id == null) {
      id = l.id();
      stats.logins.increment();
    } else if (!id.equals(l.id())) {
      throw new MalformedPacketException("H02: нэг холболтод өөр ID");
    }
    stats.packets.increment();
    stats.records.increment();
    return null;
  }
}
