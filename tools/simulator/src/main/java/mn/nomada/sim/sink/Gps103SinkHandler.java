package mn.nomada.sim.sink;

import mn.nomada.sim.gps103.Gps103Codec;
import mn.nomada.sim.proto.MalformedPacketException;
import org.jspecify.annotations.Nullable;

/**
 * GPS103 сервер тал: {@code ##,imei:…,A} → {@code LOAD}; зөвхөн цифр (heartbeat) → {@code ON};
 * {@code imei:…} байршлыг шалгаж тоолно (хариугүй). Нэвтрэлтээс өмнөх өгөгдөл, өөр IMEI, буруу
 * талбар → холболтыг хаана.
 */
final class Gps103SinkHandler extends TextSinkHandler {
  private @Nullable String imei;

  Gps103SinkHandler(SinkStats stats) {
    super(stats, ';', false, Gps103Codec.MAX_MESSAGE);
  }

  @Override
  protected @Nullable String handle(String message) {
    if (message.startsWith("##,imei:")) {
      int end = message.indexOf(',', 8);
      String id = end < 0 ? "" : message.substring(8, end);
      if (id.length() < 15 || !id.chars().allMatch(Character::isDigit)) {
        throw new MalformedPacketException("GPS103: нэвтрэлтийн IMEI");
      }
      imei = id;
      stats.logins.increment();
      return Gps103Codec.LOAD;
    }
    if (message.chars().allMatch(Character::isDigit)) {
      return Gps103Codec.ON;
    }
    Gps103Codec.Location l = Gps103Codec.parse(message);
    if (imei == null || !imei.equals(l.imei())) {
      throw new MalformedPacketException("GPS103: нэвтрэлтээс өмнө эсвэл өөр IMEI");
    }
    stats.packets.increment();
    stats.records.increment();
    return null;
  }
}
