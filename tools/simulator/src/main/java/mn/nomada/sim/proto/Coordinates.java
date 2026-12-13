package mn.nomada.sim.proto;

import java.util.Locale;

/** NMEA маягийн координат ба цагийн текст (Wialon, H02, GPS103). */
public final class Coordinates {
  private Coordinates() {}

  /**
   * {@code DDMM.MMMM} ({@code degreeDigits}=2) эсвэл {@code DDDMM.MMMM} (3); 60′ руу бөөрөнхийлбэл
   * градус нэмэгдэнэ. {@code degrees} эерэг (тэмдгийг N/S, E/W-ээр).
   */
  public static String degreesMinutes(double degrees, int degreeDigits) {
    long tenThousandths = Math.round(degrees * 60 * 10_000);
    long deg = tenThousandths / (60 * 10_000);
    long minutes = tenThousandths % (60 * 10_000);
    return String.format(
        Locale.ROOT, "%0" + degreeDigits + "d%02d.%04d", deg, minutes / 10_000, minutes % 10_000);
  }

  /** {@code DDMM.MMMM}-ийг задлах (градусын оронгийн тоо хамаарахгүй). */
  public static double parseDegreesMinutes(String value) {
    int dot = value.indexOf('.');
    int degEnd = (dot < 0 ? value.length() : dot) - 2;
    if (degEnd < 0) {
      throw new MalformedPacketException("координат: '" + value + "'");
    }
    try {
      double deg = degEnd == 0 ? 0 : Integer.parseInt(value.substring(0, degEnd));
      return deg + Double.parseDouble(value.substring(degEnd)) / 60;
    } catch (NumberFormatException e) {
      throw new MalformedPacketException("координат: '" + value + "'");
    }
  }

  /** км/ц → зангилаа (H02, GPS103-ийн хурдны нэгж). */
  public static double knots(double kmh) {
    return kmh / 1.852;
  }
}
