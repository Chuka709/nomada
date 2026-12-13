package mn.nomada.sim.track;

/** Хиймэл IMEI: 15 орон, сүүлийнх нь Luhn шалгах орон. */
public final class Imei {
  /** «00» reporting body нь туршилтын IMEI-д зориулагдсан — бодит төхөөрөмжтэй давхцахгүй. */
  private static final String PREFIX = "00";

  private Imei() {}

  /** {@code base + index}-ээс тогтмол IMEI (index 0 … 10¹² − 1). */
  public static String of(long base, int index) {
    long serial = base + index;
    if (serial < 0 || serial >= 1_000_000_000_000L) {
      throw new IllegalArgumentException("IMEI serial хязгаараас гарсан: " + serial);
    }
    String body = PREFIX + String.format("%012d", serial);
    return body + luhnDigit(body);
  }

  static int luhnDigit(String body) {
    int sum = 0;
    for (int i = 0; i < body.length(); i++) {
      int d = body.charAt(body.length() - 1 - i) - '0';
      if (i % 2 == 0) {
        d *= 2;
        if (d > 9) {
          d -= 9;
        }
      }
      sum += d;
    }
    return (10 - sum % 10) % 10;
  }

  public static boolean isValid(String imei) {
    return imei.length() == 15
        && imei.chars().allMatch(Character::isDigit)
        && luhnDigit(imei.substring(0, 14)) == imei.charAt(14) - '0';
  }
}
