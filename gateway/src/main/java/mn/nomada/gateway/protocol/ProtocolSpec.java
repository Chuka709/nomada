package mn.nomada.gateway.protocol;

import io.netty.buffer.ByteBuf;
import io.netty.channel.Channel;
import io.netty.channel.ChannelHandler;
import org.jspecify.annotations.Nullable;
import org.traccar.BaseProtocolDecoder;
import org.traccar.Protocol;
import org.traccar.model.Command;

/** Нэг протоколын gateway талын тохиргоо: Traccar-ийн decoder + манай шалгалтууд. */
public interface ProtocolSpec extends Protocol {

  /** RawPacket.protocol-д бичигдэх нэр, жижиг үсгээр (docs/03). */
  @Override
  String getName();

  /** Анхдагч порт — docs/17-ийн хүснэгт (Traccar-ийн дугаарлалттай ижил). */
  int defaultPort();

  /** Холболт бүрд шинэ frame decoder (гаралт нь нэг фреймийн {@link ByteBuf}). */
  ChannelHandler newFrameDecoder();

  /**
   * Холболт бүрд шинэ outbound encoder ({@code null} бол хэрэггүй): decoder-ийн бичсэн хариуг
   * (жишээ нь {@code String}) байт болгоно.
   */
  default @Nullable ChannelHandler newEncoder() {
    return null;
  }

  /** Холболт бүрд шинэ Traccar decoder (config, manager-уудыг дуудагч тавина). */
  BaseProtocolDecoder newProtocolDecoder();

  /**
   * Traccar шалгадаггүй бүрэн бүтэн байдлыг (CRC) шалгана. Холболтын төлөвийг (протоколын хувилбар
   * г.м.) {@code channel}-ийн атрибутад хадгалж болно; decode-оос өмнө дуудагдана.
   *
   * @return алдааны тайлбар, эсвэл зөв бол {@code null}
   */
  @Nullable String checkIntegrity(Channel channel, byte[] frame);

  /**
   * Traccar decoder-т өгөх мессеж. Анхдагч нь фрейм өөрөө; өөр төрөл (текст г.м.) буцаавал {@code
   * frame}-ийг энд чөлөөлнө. Түүхий payload (raw.packets) нь үргэлж эх байт.
   */
  default Object decoderInput(Channel channel, ByteBuf frame) {
    return frame;
  }

  /**
   * Фреймд байх ёстой бичлэгийн тоо ({@code -1}: тодорхойгүй). Traccar үүнээс цөөн бичлэг гаргавал
   * (зарим нь задарсангүй) gateway raw.undecoded-д PARSE_ERROR тэмдэглэнэ.
   */
  default int expectedRecords(Channel channel, byte[] frame) {
    return -1;
  }

  /**
   * Traccar нэг ч бичлэг задлаагүй, хариу ч бичээгүй үед төхөөрөмжид илгээх «бүтэц буруу» хариу
   * ({@code null}: хариугүй). Raw нь Kafka-д хадгалагдсаны дараа явна.
   */
  default @Nullable Object unparsedReply(Channel channel, byte[] frame) {
    return null;
  }

  /**
   * CRC зөв боловч Traccar decoder exception шидсэн фреймд төхөөрөмжид илгээх «хүлээн авлаа» хариу
   * (ADR-0009). Raw нь raw.undecoded-д {@code acks=all}-аар бичигдсэний дараа явна; ингэснээр
   * төхөөрөмжийн хар хайрцаг тэр пакет дээр гацахгүй. {@code null}: хариугүй — ACK-гүй хаана.
   */
  default @Nullable Object parseErrorAck(Channel channel, byte[] frame) {
    return null;
  }

  /**
   * Холболтын анхны (эсвэл IMEI сольсон) фрейм нь тусдаа нэвтрэлт эсэх: тийм бөгөөд бичлэггүй бол
   * raw.packets-д бичихгүй. Тусдаа нэвтрэлтгүй протокол (H02, Ruptela) {@code false} — эс бөгөөс
   * бичлэггүй анхны өгөгдлийн фрейм хаягдана (дүрэм №2).
   */
  default boolean isLogin(byte[] frame) {
    return true;
  }

  /**
   * Мессеж бүр төхөөрөмжийн id-тай протоколд (H02, GPS103) фреймээс id-г гаргана. Traccar задлаж
   * чадахгүй үед (GPS fix-гүй г.м.) төхөөрөмжийг хайгаагүй ч бүртгэлтэй бол raw-ийг түүнд
   * хамааруулж, холболтыг үлдээнэ. {@code null}: тодорхойгүй.
   */
  default @Nullable String identifier(byte[] frame) {
    return null;
  }

  /**
   * Төхөөрөмж рүү илгээх текст командыг ({@code custom}: загварын сангийн текст, жишээ нь {@code
   * getgps}) протоколын байт болгоно — Traccar-ийн encoder (ADR-0015). {@code null}: дэмжихгүй.
   */
  default @Nullable Object encodeCommand(String text) {
    return null;
  }

  /** Traccar-ийн {@code custom} команд. */
  static Command customCommand(String text) {
    Command command = new Command();
    command.setType(Command.TYPE_CUSTOM);
    command.set(Command.KEY_DATA, text);
    return command;
  }

  /**
   * Хадгалсан ганц фреймийг дахин задлахын өмнө (ADR-0044) холболтын төлөвийг фреймээс нь сэргээнэ:
   * нэвтрэлт нь хадгалагдаагүй. {@code checkIntegrity}-ээс өмнө дуудагдана.
   */
  default void restore(Channel channel, byte[] frame) {}

  /** Өгөгдөлгүй амьд байх дохио (raw.packets-д бичихгүй). */
  boolean isKeepalive(byte[] frame);
}
