package mn.nomada.sim.proto;

import io.netty.buffer.ByteBuf;
import java.util.List;

/** Төхөөрөмжийн протокол: клиент талын кодлол ба серверийн хариуг таних. */
public interface Protocol {
  /** CLI, тайлан дахь нэр: {@code teltonika}, {@code gt06}, {@code wialon}. */
  String name();

  /** docs/17-ийн портын хүснэгт. */
  int defaultPort();

  /**
   * Сервер өгөгдлийн пакет бүрийг баталгаажуулдаг эсэх. {@code false} (GT06) бол төхөөрөмж пакетыг
   * TCP-д бичигдмэгц «хүргэгдсэн» гэж үзнэ — замд тасарвал алдагдлыг зөвхөн сервер талаас харна.
   */
  boolean serverAcknowledgesData();

  /** Нэг пакетад орох дээд бичлэг. */
  int maxBatch();

  /**
   * Нэвтрэлтийн мессежтэй эсэх. {@code false} (H02, Ruptela — IMEI пакет бүрд) бол төхөөрөмж
   * холбогдмогц өгөгдөл илгээж эхэлнэ.
   */
  default boolean hasLogin() {
    return true;
  }

  /** Нэг TCP холболтын төлөв (жишээ нь GT06-ийн serial дугаар). */
  ClientSession newClientSession(String imei);

  /** Нэг холболтын клиент тал. */
  interface ClientSession {
    void writeLogin(ByteBuf out);

    /** {@code fixes}: 1 … {@link #maxBatch()}. */
    void writeData(ByteBuf out, List<Fix> fixes);

    /** Серверийн хариуг боломжтой хэмжээгээр уншиж {@code events}-д дамжуулна. */
    void decode(ByteBuf in, Events events);

    /**
     * {@code malformed} горим: кодлогдсон пакетыг сервер татгалзах ёстой болгож эвдэнэ. Анхдагч нь
     * дунд байтын нэг битийг эргүүлнэ — CRC-тэй протоколд хангалттай (ASCII-д шинэ мөр үүсгэхгүй).
     * Checksum-гүй текст протокол (H02, GPS103) тоон талбарыг тоо биш болгож дарж бичнэ.
     */
    default void corrupt(ByteBuf packet) {
      int i = packet.readerIndex() + packet.readableBytes() / 2;
      packet.setByte(i, packet.getByte(i) ^ 0x01);
    }
  }

  /**
   * Checksum-гүй текст пакетыг эвдэх: дунд хэсгээс хойших эхний цифрийг {@code 'x'} болгоно (тоон
   * талбар — координат, огноо, IMEI — форматаас гарна).
   */
  static void corruptFirstDigitAfterMiddle(ByteBuf packet) {
    int end = packet.writerIndex();
    for (int i = packet.readerIndex() + packet.readableBytes() / 2; i < end; i++) {
      byte b = packet.getByte(i);
      if (b >= '0' && b <= '9') {
        packet.setByte(i, 'x');
        return;
      }
    }
    throw new IllegalStateException("эвдэх цифр олдсонгүй");
  }

  /** Серверийн хариунаас үүсэх үйл явдал. */
  interface Events {
    void loginAccepted();

    void loginRejected();

    /** Сервер {@code count} бичлэг хүлээн авснаа баталсан. */
    void acknowledged(int count);

    /** Хариу протоколд нийцэхгүй эсвэл сервер алдаа буцаасан. */
    void protocolError();
  }
}
