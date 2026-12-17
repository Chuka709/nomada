package mn.nomada.sim;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.Callable;
import mn.nomada.sim.replay.WlnReplay;
import org.jspecify.annotations.Nullable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/**
 * Wialon-ы мессежийн экспорт (.wln)-ийг gateway-ийн Wialon IPS порт руу дахин тоглуулна: бодит
 * машины түүхийг манай pipeline-аар (gateway → Kafka → stream) дамжуулж, Wialon-ы тайлантай (аялал,
 * зогсолт, хурд хэтрэлт) харьцуулахад. Файлын агуулгыг repo-д хэзээ ч бүү хадгал — зөвхөн уншина.
 */
@Command(
    name = "replay",
    mixinStandardHelpOptions = true,
    exitCodeOnInvalidInput = Main.EXIT_ERROR,
    description =
        "Wialon-ы .wln экспортыг gateway рүү Wialon IPS-ээр дахин тоглуулна (IMEI-г эхлээд бүртгэ).")
final class ReplayCommand implements Callable<Integer> {
  @Option(names = "--file", required = true, description = ".wln файл")
  Path file = Path.of("");

  @Option(names = "--imei", required = true, description = "Gateway-д бүртгэлтэй IMEI")
  String imei = "";

  @Option(names = "--password", description = "IPS нууц үг (анхдагч: ${DEFAULT-VALUE})")
  String password = "NA";

  @Option(names = "--host", description = "Gateway хост (анхдагч: ${DEFAULT-VALUE})")
  String host = "127.0.0.1";

  @Option(names = "--port", description = "Gateway-ийн Wialon IPS порт (анхдагч: ${DEFAULT-VALUE})")
  int port = 5039;

  @Option(
      names = "--batch",
      description = "Нэг #B# багц дахь бичлэг (1–255, анхдагч: ${DEFAULT-VALUE})")
  int batch = 100;

  @Option(
      names = "--speed",
      description =
          "Хугацааг хэд дахин шахах (0 = ACK зөвшөөрөх хэрээр хурдан, 60 = 1 цаг 1 минутад; анхдагч: ${DEFAULT-VALUE})")
  double speed = 0;

  @Option(names = "--from", description = "Эхлэх мөч (ISO-8601 UTC, жишээ 2026-11-04T00:00:00Z)")
  @Nullable Instant from;

  @Option(names = "--to", description = "Дуусах мөч (ISO-8601 UTC, орохгүй)")
  @Nullable Instant to;

  @Option(
      names = "--timeout",
      defaultValue = "20s",
      description = "Холболт ба ACK-ийн хугацаа (анхдагч: ${DEFAULT-VALUE})")
  Duration timeout = Duration.ofSeconds(20);

  private final PrintStream log;

  ReplayCommand() {
    this(System.err);
  }

  ReplayCommand(PrintStream log) {
    this.log = log;
  }

  @Override
  public Integer call() throws IOException, InterruptedException {
    if (batch < 1 || batch > 255) {
      throw new IllegalArgumentException("--batch 1–255");
    }
    if (speed < 0) {
      throw new IllegalArgumentException("--speed ≥ 0");
    }
    List<String> lines = new ArrayList<>();
    try (BufferedReader r = Files.newBufferedReader(file, StandardCharsets.UTF_8)) {
      for (String line = r.readLine(); line != null; line = r.readLine()) {
        lines.add(line);
      }
    }
    WlnReplay.Result result =
        new WlnReplay(host, port, imei, password, batch, speed, from, to, timeout, log).run(lines);
    System.out.println(
        String.format(
            Locale.ROOT,
            "{\"lines\":%d,\"skipped\":%d,\"sent\":%d,\"acked\":%d,\"batches\":%d,\"elapsed_ms\":%d}",
            lines.size(),
            result.skipped(),
            result.sent(),
            result.acked(),
            result.batches(),
            result.elapsedMs()));
    return result.acked() == result.sent() ? 0 : Main.EXIT_LOSS;
  }
}
