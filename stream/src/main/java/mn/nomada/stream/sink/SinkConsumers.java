package mn.nomada.stream.sink;

import java.util.Map;
import org.apache.kafka.clients.consumer.ConsumerConfig;
import org.apache.kafka.clients.consumer.KafkaConsumer;
import org.apache.kafka.clients.consumer.RangeAssignor;
import org.apache.kafka.common.serialization.ByteArrayDeserializer;
import org.apache.kafka.common.serialization.StringDeserializer;

/** {@link BatchingConsumer}-ийн Kafka consumer: sink бүр өөрийн group-тэй. */
public final class SinkConsumers {

  private final String bootstrap;

  public SinkConsumers(String bootstrap) {
    this.bootstrap = bootstrap;
  }

  public KafkaConsumer<String, byte[]> group(String group, int maxPoll) {
    return new KafkaConsumer<>(
        Map.<String, Object>of(
            ConsumerConfig.BOOTSTRAP_SERVERS_CONFIG,
            bootstrap,
            ConsumerConfig.GROUP_ID_CONFIG,
            group,
            ConsumerConfig.ENABLE_AUTO_COMMIT_CONFIG,
            false,
            ConsumerConfig.AUTO_OFFSET_RESET_CONFIG,
            "earliest",
            // telemetry.clean-ийг transaction-оор бичдэг (EOS) — зөвхөн commit болсныг уншина.
            ConsumerConfig.ISOLATION_LEVEL_CONFIG,
            "read_committed",
            ConsumerConfig.MAX_POLL_RECORDS_CONFIG,
            maxPoll,
            // Eager rebalance: BatchingConsumer буферээ хаяж, commit хийсэн offset-оос дахин
            // уншина.
            ConsumerConfig.PARTITION_ASSIGNMENT_STRATEGY_CONFIG,
            RangeAssignor.class.getName(),
            ConsumerConfig.GROUP_PROTOCOL_CONFIG,
            "classic"),
        new StringDeserializer(),
        new ByteArrayDeserializer());
  }
}
