package mn.nomada.gateway.pipeline;

import com.code_intelligence.jazzer.api.FuzzedDataProvider;
import com.code_intelligence.jazzer.junit.FuzzTest;
import java.util.Random;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Decoder-ийн fuzz (docs/14). {@code ./gradlew test}: {@code @FuzzTest} нь олдсон алдааны оролтыг
 * ({@code src/test/resources/.../DecoderFuzzTestInputs/<протокол>/}) давтана, {@code smoke} нь
 * тогтмол seed-тэй санамсаргүй оролтоор PR бүрд ажиллана. Шөнийн fuzz: {@code JAZZER_FUZZ=1
 * ./gradlew test --rerun --tests '*DecoderFuzzTest.teltonika'}
 * (.github/workflows/gateway-fuzz.yml).
 */
class DecoderFuzzTest {

  /** PR бүрд: протокол бүрт тогтмол seed-тэй оролт (алдаа гарвал seed-ээр давтана). */
  @ParameterizedTest
  @ValueSource(
      strings = {
        "teltonika",
        "gt06",
        "wialon",
        "h02",
        "gps103",
        "ruptela",
        "meitrack",
        "fifotrack"
      })
  void smoke(String protocol) {
    DecoderFuzz.Target target = DecoderFuzz.target(protocol);
    for (int seed = 0; seed < 200; seed++) {
      try {
        DecoderFuzz.run(target, DecoderFuzz.of(new Random(seed)));
      } catch (AssertionError | RuntimeException e) {
        throw new AssertionError(protocol + " seed=" + seed + ": " + e.getMessage(), e);
      }
    }
  }

  private static DecoderFuzz.Input of(FuzzedDataProvider data) {
    return new DecoderFuzz.Input() {
      @Override
      public int nextInt(int min, int max) {
        return data.consumeInt(min, max);
      }

      @Override
      public byte[] bytes(int maxLength) {
        return data.consumeBytes(data.consumeInt(0, maxLength));
      }

      @Override
      public boolean exhausted() {
        return data.remainingBytes() == 0;
      }
    };
  }

  private static void fuzz(String protocol, FuzzedDataProvider data) {
    DecoderFuzz.run(DecoderFuzz.target(protocol), of(data));
  }

  @FuzzTest(maxDuration = "10m")
  void teltonika(FuzzedDataProvider data) {
    fuzz("teltonika", data);
  }

  @FuzzTest(maxDuration = "10m")
  void gt06(FuzzedDataProvider data) {
    fuzz("gt06", data);
  }

  @FuzzTest(maxDuration = "10m")
  void wialon(FuzzedDataProvider data) {
    fuzz("wialon", data);
  }

  @FuzzTest(maxDuration = "10m")
  void h02(FuzzedDataProvider data) {
    fuzz("h02", data);
  }

  @FuzzTest(maxDuration = "10m")
  void gps103(FuzzedDataProvider data) {
    fuzz("gps103", data);
  }

  @FuzzTest(maxDuration = "10m")
  void ruptela(FuzzedDataProvider data) {
    fuzz("ruptela", data);
  }

  @FuzzTest(maxDuration = "10m")
  void meitrack(FuzzedDataProvider data) {
    fuzz("meitrack", data);
  }

  @FuzzTest(maxDuration = "10m")
  void fifotrack(FuzzedDataProvider data) {
    fuzz("fifotrack", data);
  }
}
