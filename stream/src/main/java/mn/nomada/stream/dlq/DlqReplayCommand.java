package mn.nomada.stream.dlq;

import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.concurrent.Callable;
import mn.nomada.stream.Topics;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.producer.ProducerRecord;
import org.apache.kafka.common.PartitionInfo;
import org.apache.kafka.common.TopicPartition;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.StringDeserializer;
import org.jspecify.annotations.Nullable;
import picocli.CommandLine.Command;
import picocli.CommandLine.Option;

/**
 * {@code stream dlq-replay} — {@code stream.dlq}-ийн мессежийг эх topic руу буцаана (код/схем
 * зассаны дараа). Анхдагч нь зөвхөн тоолно (dry-run); {@code --execute}-тэй үед бичнэ. DLQ-ээс
 * устгахгүй — дахин ажиллуулбал дахин бичнэ (dedupe, ReplacingMergeTree давхардлыг нэгтгэнэ).
 */
@Command(
    name = "dlq-replay",
    mixinStandardHelpOptions = true,
    description = "stream.dlq → эх topic (telemetry.decoded/clean). Анхдагч: dry-run")
public final class DlqReplayCommand implements Callable<Integer> {

  private static final Duration API_TIMEOUT = Duration.ofSeconds(30);

  @Option(names = "--bootstrap", defaultValue = "localhost:9092", description = "Kafka")
  String bootstrap = "localhost:9092";

  @Option(names = "--stage", description = "dedupe | clickhouse")
  @Nullable String stage;

  @Option(names = "--reason", description = "protobuf | invalid_id | rejected")
  @Nullable String reason;

  @Option(names = "--since", description = "dlq.at_ms ≥ (ISO-8601 UTC, жишээ 2026-12-15T00:00:00Z)")
  @Nullable Instant since;

  @Option(names = "--until", description = "dlq.at_ms < (ISO-8601 UTC)")
  @Nullable Instant until;

  @Option(names = "--limit", defaultValue = "10000", description = "Хамгийн ихдээ буцаах тоо")
  int limit = 10_000;

  @Option(names = "--execute", description = "Үнэхээр бичих (үгүй бол зөвхөн тоолно)")
  boolean execute;

  @Option(
      names = "--read-timeout",
      defaultValue = "PT60S",
      description = "DLQ-г уншиж дуусгах хугацаа")
  Duration readTimeout = Duration.ofSeconds(60);

  @Override
  public Integer call() throws Exception {
    DlqReplay.Filter filter =
        new DlqReplay.Filter(
            stage,
            reason,
            since == null ? 0 : since.toEpochMilli(),
            until == null ? Long.MAX_VALUE : until.toEpochMilli());
    List<ProducerRecord<String, byte[]>> out = new ArrayList<>();
    Map<String, Integer> byKind = new TreeMap<>();
    long scanned = 0;
    boolean complete;
    try (KafkaConsumer<String, byte[]> consumer = consumer()) {
      List<TopicPartition> parts = new ArrayList<>();
      for (PartitionInfo p : consumer.partitionsFor(Topics.STREAM_DLQ, API_TIMEOUT)) {
        parts.add(new TopicPartition(p.topic(), p.partition()));
      }
      // Эхлэх агшны [эхлэл, төгсгөл) — уншиж байх зуур нэмэгдсэнийг оруулахгүй (тогтвортой тоо).
      // Зөвхөн өгөгдөлтэй partition-ийг assign хийж, тодорхой offset руу seek (lazy reset-гүй).
      Map<TopicPartition, Long> begin = consumer.beginningOffsets(parts, API_TIMEOUT);
      Map<TopicPartition, Long> end = new HashMap<>();
      consumer
          .endOffsets(parts, API_TIMEOUT)
          .forEach((tp, e) -> {
            if (e > begin.getOrDefault(tp, e)) {
              end.put(tp, e);
            }
          });
      consumer.assign(end.keySet());
      end.keySet().forEach(tp -> consumer.seek(tp, begin.getOrDefault(tp, 0L)));
      long deadline = System.nanoTime() + readTimeout.toNanos();
      complete = caughtUp(consumer, end);
      while (!complete && out.size() <= limit && System.nanoTime() < deadline) {
        for (ConsumerRecord<String, byte[]> r : consumer.poll(Duration.ofMillis(500))) {
          Long stop = end.get(new TopicPartition(r.topic(), r.partition()));
          if (stop == null || r.offset() >= stop || out.size() > limit) {
            continue;
          }
          scanned++;
          Optional<ProducerRecord<String, byte[]>> replay = DlqReplay.replay(r, filter);
          if (replay.isPresent()) {
            out.add(replay.get());
            String kind =
                DlqReplay.header(r.headers(), Dlq.STAGE)
                    + "/"
                    + DlqReplay.header(r.headers(), Dlq.REASON)
                    + " → "
                    + replay.get().topic();
            byKind.merge(kind, 1, Integer::sum);
          }
        }
        complete = caughtUp(consumer, end);
      }
    }
    System.out.printf("stream.dlq: уншсан=%d таарсан=%d%n", scanned, out.size());
    byKind.forEach((k, v) -> System.out.printf("  %s: %d%n", k, v));
    if (!complete && out.size() <= limit) {
      System.out.println("АНХААР: DLQ-г хугацаандаа бүрэн уншиж чадсангүй (--read-timeout)");
    }
    if (out.size() > limit) {
      // Дахин ажиллуулахад мөн эхний мессежүүдээс эхэлнэ — хэсэгчлэн бичвэл үлдсэн нь хэзээ ч
      // буцаагдахгүй. Тиймээс бүгдийг нь эсвэл юуг ч үгүй.
      System.out.printf(
          "ЗОГСОВ: таарсан нь --limit %d-оос их — --since/--until/--stage/--reason-оор нарийсгана уу"
              + " (юу ч бичээгүй)%n",
          limit);
      return 2;
    }
    if (!complete && out.size() <= limit) {
      // Хэсэгчлэн уншсан — бичвэл дахин ажиллуулахад мөн давхар бичнэ.
      if (execute) {
        System.out.println("ЗОГСОВ: DLQ-г бүрэн уншаагүй тул юу ч бичээгүй (--read-timeout)");
        return 3;
      }
    }
    if (!execute) {
      System.out.println("dry-run: юу ч бичээгүй. Бичих бол --execute");
      return 0;
    }
    try (KafkaDlqWriter writer = new KafkaDlqWriter(bootstrap)) {
      for (int i = 0; i < out.size(); i += 1000) {
        writer.write(out.subList(i, Math.min(out.size(), i + 1000)));
      }
    }
    System.out.printf("буцаасан=%d (acks=all баталгаатай)%n", out.size());
    return 0;
  }

  private static boolean caughtUp(
      KafkaConsumer<String, byte[]> consumer, Map<TopicPartition, Long> end) {
    for (Map.Entry<TopicPartition, Long> e : end.entrySet()) {
      if (consumer.position(e.getKey(), API_TIMEOUT) < e.getValue()) {
        return false;
      }
    }
    return true;
  }

  private KafkaConsumer<String, byte[]> consumer() {
    return new KafkaConsumer<>(
        Map.<String, Object>of(
            ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG,
            bootstrap,
            ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG,
            false,
            ConsumerConfig.ISOLATION_LEVEL_CONFIG,
            "read_committed",
            ConsumerConfig.MAX_POLL_RECORDS_CONFIG,
            2000,
            ConsumerConfig.REQUEST_TIMEOUT_MS_CONFIG,
            30_000,
            ConsumerConfig.DEFAULT_API_TIMEOUT_MS_CONFIG,
            (int) API_TIMEOUT.toMillis()),
        new StringDeserializer(),
        new ByteArrayDeserializer());
  }
}
