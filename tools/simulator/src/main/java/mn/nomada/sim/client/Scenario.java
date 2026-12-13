package mn.nomada.sim.client;

import java.time.Duration;
import java.util.Locale;

/**
 * Туршилтын горим (docs/17 «Өгөгдөл ба симулятор»).
 *
 * @param at {@code blackbox}/{@code storm}: эхэлснээс хойш тасралт болох мөч
 * @param outage {@code blackbox}: сүлжээгүй байх хугацаа (энэ хугацаанд хар хайрцагт хуримтлагдана)
 * @param share горимд хамрагдах хэсэг: {@code blackbox}/{@code storm} — төхөөрөмжийн, {@code late}
 *     — бичлэгийн, {@code malformed} — пакетын
 * @param lateBy {@code late}: бичлэгийн цагийг хамгийн ихдээ хэдээр хоцроох
 */
public record Scenario(Mode mode, Duration at, Duration outage, double share, Duration lateBy) {
  public static final Scenario NORMAL =
      new Scenario(Mode.NORMAL, Duration.ZERO, Duration.ZERO, 0, Duration.ZERO);

  public enum Mode {
    /** Тогтмол илгээлт. */
    NORMAL(0),
    /** Сүлжээ тасарч хар хайрцагт хуримтлуулаад, сэргэхэд хамт хоослох. */
    BLACKBOX(1.0),
    /** Хуучин цагийн тэмдэгтэй (хоцорсон) бичлэг. */
    LATE(0.1),
    /** CRC эвдэрсэн пакет — gateway хүлээж авах ёсгүй. */
    MALFORMED(0.01),
    /** Бүх төхөөрөмж нэг зэрэг тасарч тэр дороо дахин холбогдох (холболтын шуурга). */
    STORM(1.0);

    /** {@code --share} өгөөгүй үеийн хэсэг. */
    public final double defaultShare;

    Mode(double defaultShare) {
      this.defaultShare = defaultShare;
    }

    public String cliName() {
      return name().toLowerCase(Locale.ROOT);
    }

    /** Тасралт (дахин холболт) үүсгэдэг горим. */
    public boolean disrupts() {
      return this == BLACKBOX || this == STORM;
    }
  }

  public Scenario {
    require(!at.isNegative() && !outage.isNegative() && !lateBy.isNegative(), "хугацаа сөрөг биш");
    require(share >= 0 && share <= 1, "share 0–1");
    require(mode != Mode.BLACKBOX || outage.toMillis() >= 100, "blackbox: outage ≥ 100ms");
    require(mode != Mode.LATE || lateBy.toMillis() >= 1_000, "late: late-by ≥ 1s");
  }

  private static void require(boolean ok, String message) {
    if (!ok) {
      throw new IllegalArgumentException(message);
    }
  }
}
