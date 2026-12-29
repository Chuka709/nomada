package mn.nomada.stream.health;

import java.time.Duration;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.apache.kafka.clients.admin.Admin;
import org.apache.kafka.clients.admin.ListOffsetsOptions;
import org.apache.kafka.clients.admin.ListOffsetsResult.ListOffsetsResultInfo;
import org.apache.kafka.clients.admin.OffsetSpec;
import org.apache.kafka.clients.consumer.OffsetAndMetadata;
import org.apache.kafka.common.IsolationLevel;
import org.apache.kafka.common.TopicPartition;

/**
 * Consumer group-ийн committed offset, partition-ийн эхлэл ба end (read_committed LSO). {@link
 * StallWatchdog} ба {@link ConsumerLag} хоёулаа ашиглана.
 */
final class GroupOffsets {

  private GroupOffsets() {}

  static Map<TopicPartition, StallDetector.Offsets> read(
      Admin admin, String group, Duration callTimeout)
      throws ExecutionException, InterruptedException, TimeoutException {
    long ms = callTimeout.toMillis();
    Map<TopicPartition, OffsetAndMetadata> committed =
        admin
            .listConsumerGroupOffsets(group)
            .partitionsToOffsetAndMetadata()
            .get(ms, TimeUnit.MILLISECONDS);
    Map<TopicPartition, OffsetSpec> latest = new HashMap<>();
    Map<TopicPartition, OffsetSpec> earliest = new HashMap<>();
    committed.forEach((tp, om) -> {
      if (om != null) {
        latest.put(tp, OffsetSpec.latest());
        earliest.put(tp, OffsetSpec.earliest());
      }
    });
    if (latest.isEmpty()) {
      return Map.of();
    }
    Map<TopicPartition, ListOffsetsResultInfo> starts =
        admin.listOffsets(earliest).all().get(ms, TimeUnit.MILLISECONDS);
    Map<TopicPartition, ListOffsetsResultInfo> ends =
        admin
            .listOffsets(latest, new ListOffsetsOptions(IsolationLevel.READ_COMMITTED))
            .all()
            .get(ms, TimeUnit.MILLISECONDS);
    Map<TopicPartition, StallDetector.Offsets> out = new HashMap<>();
    ends.forEach((tp, info) -> {
      OffsetAndMetadata om = committed.get(tp);
      ListOffsetsResultInfo first = starts.get(tp);
      if (om != null && first != null) {
        out.put(tp, new StallDetector.Offsets(om.offset(), first.offset(), info.offset()));
      }
    });
    return out;
  }
}
