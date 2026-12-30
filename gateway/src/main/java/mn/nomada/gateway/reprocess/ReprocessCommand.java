package mn.nomada.gateway.reprocess;

import com.google.protobuf.Timestamp;
import java.io.PrintWriter;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.concurrent.Callable;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import mn.nomada.gateway.Main;
import mn.nomada.gateway.Topics;
import mn.nomada.gateway.kafka.KafkaRecordSink;
import mn.nomada.gateway.pipeline.Redecoder;
import mn.nomada.gateway.protocol.ProtocolSpec;
import mn.nomada.gateway.protocol.Protocols;
import mn.nomada.gateway.registry.DeviceRegistry;
import mn.nomada.gateway.registry.RegistryLoader;
import mn.nomada.gateway.reprocess.Selection.Verdict;
import mn.nomada.schemas.telemetry.v1.RawPacket;
import mn.nomada.schemas.telemetry.v1.UndecodedPacket;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import picocli.CommandLine.Command;
import picocli.CommandLine.Model.CommandSpec;
import picocli.CommandLine.Option;
import picocli.CommandLine.Spec;

/**
 * Decoder зассаны дараа {@code raw.undecoded}-ийн пакетыг дахин задалж, бичлэгийг {@code
 * telemetry.decoded}-д нөхнө (ADR-0044, runbook {@code undecoded-reprocess.md}).
 *
 * <p>Давтан ажиллуулж болно: бүрэн задарсан пакетыг {@code resolved_at}-тай дахин бичиж тэмдэглэнэ,
 * дараагийн удаа алгасна. Тэмдэглэхээс өмнө тасарвал ижил бичлэг дахин орно — stream болон
 * ClickHouse давхардлыг нэгтгэнэ.
 */
@Command(
    name = "reprocess",
    mixinStandardHelpOptions = true,
    description =
        "Задраагүй пакетыг (raw.undecoded) энэ хувилбарын decoder-оор дахин задална. Анхдагч:"
            + " dry-run")
public final class ReprocessCommand implements Callable<Integer> {

  private static final Logger LOG = LoggerFactory.getLogger(ReprocessCommand.class);
  private static final int BATCH = 200;

  @Spec private @Nullable CommandSpec spec;

  @Option(names = "--kafka", description = "Kafka bootstrap (анхдагч: ${DEFAULT-VALUE})")
  String kafka = "localhost:9092";

  @Option(names = "--protocol", description = "Зөвхөн энэ протокол (teltonika, gt06, wialon …)")
  @Nullable String protocol;

  @Option(names = "--identifier", description = "Зөвхөн энэ төхөөрөмж (IMEI)")
  @Nullable String identifier;

  @Option(
      names = "--since",
      description = "Үүнээс хойш хүлээн авсан (ISO-8601 UTC, жишээ 2026-12-15T00:00:00Z)")
  @Nullable Instant since;

  @Option(names = "--until", description = "Үүнээс өмнө хүлээн авсан (ISO-8601 UTC)")
  @Nullable Instant until;

  @Option(
      names = "--limit",
      description = "Нэг удаад дахин задлах пакетын дээд тоо (анхдагч: ${DEFAULT-VALUE})")
  int limit = 10_000;

  @Option(names = "--execute", description = "Үнэхээр бичих (үгүй бол зөвхөн туршиж тоолно)")
  boolean execute;

  @Option(
      names = "--read-timeout",
      description = "Topic-ийг нэг удаа уншиж дуусгах хугацаа (анхдагч: ${DEFAULT-VALUE})")
  Duration readTimeout = Duration.ofMinutes(5);

  /** Протокол, шалтгаанаар. */
  private static final class Tally {
    int packets;
    int complete;
    int partial;
    int records;
  }

  /** Сонгосон пакет, анх бүртгэгдсэн бүх алдааных нь хамт. */
  private record Candidate(UndecodedPacket packet, Set<String> failures) {}

  /** Нэг пакетын Kafka-д бичих зүйл. */
  private record Fixed(UndecodedPacket packet, Redecoder.Result result) {}

  @Override
  public Integer call() throws Exception {
    PrintWriter out = Objects.requireNonNull(spec, "picocli").commandLine().getOut();
    DeviceRegistry registry = new DeviceRegistry();
    try (RegistryLoader loader = new RegistryLoader(kafka, registry)) {
      loader.start(Duration.ofSeconds(60));
    }
    Map<Verdict, Integer> skipped = new EnumMap<>(Verdict.class);
    Map<String, Candidate> packets;
    try (UndecodedLog log = new UndecodedLog(kafka, readTimeout)) {
      packets = select(log, registry.tenants(), skipped);
    }
    skipped.forEach((verdict, n) -> {
      if (!verdict.text.isEmpty()) {
        out.printf("алгассан: %d — %s%n", n, verdict.text);
      }
    });
    if (packets.size() > limit) {
      // Хэсэгчлэн бичвэл аль нь үлдсэнийг хэн ч мэдэхгүй.
      out.printf(
          "ЗОГСОВ: таарсан нь --limit %d-оос их. --since/--until/--protocol/--identifier-оор"
              + " нарийсгана уу (юу ч бичээгүй)%n",
          limit);
      return 2;
    }

    Map<String, Tally> tallies = new TreeMap<>();
    List<Fixed> fixed = decode(packets.values(), tallies);
    out.printf("дахин задалсан пакет: %d%n", packets.size());
    tallies.forEach((kind, t) ->
        out.printf(
            "  %s: %d пакет, бүрэн задарсан %d, хэсэгчлэн %d, задраагүй %d, бичлэг %d%n",
            kind, t.packets, t.complete, t.partial, t.packets - t.complete - t.partial, t.records));
    if (!execute) {
      out.println("dry-run: юу ч бичээгүй. Бичих бол --execute");
      return 0;
    }
    try (KafkaRecordSink sink = new KafkaRecordSink(kafka, "gateway-reprocess")) {
      sink.warmUp(
          Duration.ofSeconds(30),
          Topics.RAW_PACKETS,
          Topics.TELEMETRY_DECODED,
          Topics.RAW_UNDECODED);
      for (int i = 0; i < fixed.size(); i += BATCH) {
        write(sink, fixed.subList(i, Math.min(i + BATCH, fixed.size())));
      }
    }
    out.printf("нөхсөн пакет: %d (acks=all баталгаатай)%n", fixed.size());
    return 0;
  }

  private Map<String, Candidate> select(
      UndecodedLog log, Set<String> tenants, Map<Verdict, Integer> skipped) {
    // Тэмдэглэгээ нь пакетынхаа дараа бичигддэг тул эхлээд бүгдийг нь цуглуулна.
    Set<String> resolved = new HashSet<>();
    log.read(p -> {
      if (p.hasResolvedAt()) {
        resolved.add(p.getRaw().getPacketId());
      }
    });
    Selection.Filter filter = new Selection.Filter(protocol, identifier, since, until);
    Map<String, Candidate> packets = new LinkedHashMap<>();
    log.read(p -> {
      String id = p.getRaw().getPacketId();
      if (resolved.contains(id) || packets.size() > limit) {
        return;
      }
      Verdict verdict = Selection.of(p, filter, tenants);
      if (verdict == Verdict.TAKE) {
        packets
            .computeIfAbsent(id, k -> new Candidate(p, new HashSet<>()))
            .failures()
            .add(Redecoder.failure(p));
      } else {
        skipped.merge(verdict, 1, Integer::sum);
      }
    });
    return packets;
  }

  private static List<Fixed> decode(Iterable<Candidate> candidates, Map<String, Tally> tallies) {
    Redecoder decoder = new Redecoder(Main.DECODER_VERSION);
    List<Fixed> fixed = new ArrayList<>();
    for (Candidate candidate : candidates) {
      UndecodedPacket packet = candidate.packet();
      RawPacket raw = packet.getRaw();
      Tally tally =
          tallies.computeIfAbsent(
              raw.getProtocol() + " " + packet.getReason().name(), k -> new Tally());
      tally.packets++;
      ProtocolSpec protocol = Protocols.byName().get(raw.getProtocol());
      if (protocol == null) {
        continue; // Selection шалгасан
      }
      Redecoder.Result result;
      try {
        result = decoder.decode(protocol, raw);
      } catch (RuntimeException e) {
        LOG.warn("{}: дахин задлахад алдаа", raw.getPacketId(), e);
        continue; // нэг пакет бусдыг зогсоохгүй
      }
      if (result.records().isEmpty()
          || (!result.complete() && result.failures().equals(candidate.failures()))) {
        continue; // өөрчлөгдөөгүй: задарсан хэсэг нь анх ирэхдээ орсон
      }
      tally.records += result.records().size();
      if (result.complete()) {
        tally.complete++;
      } else {
        tally.partial++;
      }
      fixed.add(new Fixed(packet, result));
    }
    return fixed;
  }

  /** Эхлээд өгөгдөл, баталгаажсаны дараа «нөхсөн» тэмдэглэгээ: дунд нь тасарвал алдагдахгүй. */
  private static void write(KafkaRecordSink sink, List<Fixed> batch) throws Exception {
    List<CompletableFuture<Void>> data = new ArrayList<>();
    for (Fixed f : batch) {
      RawPacket raw = f.packet().getRaw();
      // PARSE_ERROR-ийн үед raw.packets-д ороогүй; орсон бол ижил packet_id нэгтгэгдэнэ.
      data.add(sink.send(Topics.RAW_PACKETS, raw.getUnitId(), raw.toByteArray()));
      for (byte[] record : f.result().records()) {
        data.add(sink.send(Topics.TELEMETRY_DECODED, raw.getUnitId(), record));
      }
    }
    await(data);
    Instant now = Instant.now();
    Timestamp at =
        Timestamp.newBuilder().setSeconds(now.getEpochSecond()).setNanos(now.getNano()).build();
    List<CompletableFuture<Void>> marks = new ArrayList<>();
    for (Fixed f : batch) {
      if (f.result().complete()) {
        UndecodedPacket mark = f.packet().toBuilder().setResolvedAt(at).build();
        marks.add(
            sink.send(
                Topics.RAW_UNDECODED, mark.getRaw().getDeviceIdentifier(), mark.toByteArray()));
      }
    }
    await(marks);
  }

  private static void await(List<CompletableFuture<Void>> sends) throws Exception {
    CompletableFuture.allOf(sends.toArray(CompletableFuture[]::new)).get(150, TimeUnit.SECONDS);
  }
}
