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

  /** Нэг TCP холболтын төлөв (жишээ нь GT06-ийн serial дугаар). */
  ClientSession newClientSession(String imei);

  /** Нэг холболтын клиент тал. */
  interface ClientSession {
    void writeLogin(ByteBuf out);

    /** {@code fixes}: 1 … {@link #maxBatch()}. */
    void writeData(ByteBuf out, List<Fix> fixes);

    /** Серверийн хариуг боломжтой хэмжээгээр уншиж {@code events}-д дамжуулна. */
    void decode(ByteBuf in, Events events);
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
