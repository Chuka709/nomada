package mn.nomada.sim.replay;

import java.io.IOException;
import java.io.PrintStream;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * .wln мөрүүдийг цагийн дарааллаар эрэмбэлж, {@code batch}-аар gateway рүү илгээнэ. {@code speed} >
 * 0 бол багц хоорондын завсарлагыг бодит хугацааны {@code 1/speed}-ээр хүлээнэ (зам «амьд»-аар
 * гүйнэ), 0 бол ACK ирмэгц дараагийнхыг илгээнэ.
 */
public final class WlnReplay {
  /** Нэг завсарлагыг үүнээс урт хүлээхгүй (шөнийн урт зогсолт тоглуулалтыг гацаахгүй). */
  static final Duration MAX_PAUSE = Duration.ofSeconds(5);

  public record Result(int skipped, int sent, int acked, int batches, long elapsedMs) {}

  private final String host;
  private final int port;
  private final String imei;
  private final String password;
  private final int batch;
  private final double speed;
  private final @Nullable Instant from;
  private final @Nullable Instant to;
  private final Duration timeout;
  private final PrintStream log;

  public WlnReplay(
      String host,
      int port,
      String imei,
      String password,
      int batch,
      double speed,
      @Nullable Instant from,
      @Nullable Instant to,
      Duration timeout,
      PrintStream log) {
    this.host = host;
    this.port = port;
    this.imei = imei;
    this.password = password;
    this.batch = batch;
    this.speed = speed;
    this.from = from;
    this.to = to;
    this.timeout = timeout;
    this.log = log;
  }

  /** Хүрээнд орох бичлэгүүд, цагийн дарааллаар; эвдэрсэн мөрийг {@code skipped}-д тоолно. */
  static List<WlnRecord> select(
      List<String> lines, @Nullable Instant from, @Nullable Instant to, int[] skipped) {
    List<WlnRecord> out = new ArrayList<>();
    for (String line : lines) {
      if (line.isBlank()) {
        continue;
      }
      WlnRecord r = WlnRecord.parse(line);
      if (r == null) {
        skipped[0]++;
        continue;
      }
      if (from != null && r.timeMs() < from.toEpochMilli()) {
        continue;
      }
      if (to != null && r.timeMs() >= to.toEpochMilli()) {
        continue;
      }
      out.add(r);
    }
    out.sort(Comparator.comparingLong(WlnRecord::timeMs));
    return out;
  }

  public Result run(List<String> lines) throws IOException, InterruptedException {
    int[] skipped = {0};
    List<WlnRecord> records = select(lines, from, to, skipped);
    long started = System.nanoTime();
    int sent = 0;
    int acked = 0;
    int batches = 0;
    try (WialonReplayClient client = new WialonReplayClient(host, port, imei, password, timeout)) {
      for (int i = 0; i < records.size(); i += batch) {
        List<WlnRecord> chunk = records.subList(i, Math.min(records.size(), i + batch));
        if (speed > 0 && i > 0) {
          long gapMs = chunk.get(0).timeMs() - records.get(i - 1).timeMs();
          long pause = Math.min(MAX_PAUSE.toMillis(), Math.round(gapMs / speed));
          if (pause > 0) {
            Thread.sleep(pause);
          }
        }
        List<String> ips = new ArrayList<>(chunk.size());
        for (WlnRecord r : chunk) {
          ips.add(r.ipsRecord());
        }
        int n = client.send(ips);
        sent += chunk.size();
        acked += n;
        batches++;
        if (n != chunk.size()) {
          log.printf("Багц %d: %d бичлэгээс %d баталгаажсан%n", batches, chunk.size(), n);
        }
        if (batches % 50 == 0) {
          log.printf("%d / %d бичлэг%n", sent, records.size());
        }
      }
    }
    return new Result(skipped[0], sent, acked, batches, (System.nanoTime() - started) / 1_000_000L);
  }
}
