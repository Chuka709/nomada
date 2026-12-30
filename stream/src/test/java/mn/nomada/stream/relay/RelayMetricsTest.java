package mn.nomada.stream.relay;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import io.micrometer.prometheusmetrics.PrometheusMeterRegistry;
import mn.nomada.stream.metrics.MetricsServer;
import org.junit.jupiter.api.Test;

/** Нэрийг infra/monitoring/service.rules.yaml ашигладаг. */
class RelayMetricsTest {

  @Test
  void backlogAndLastSuccessAreExported() {
    PrometheusMeterRegistry meters = MetricsServer.newRegistry("relay");
    RelayCommand relay = new RelayCommand();
    relay.bindTo(meters);
    assertEquals(0.0, meters.get("relay.last.success.timestamp").gauge().value());
    assertTrue(Double.isNaN(meters.get("relay.outbox.oldest").gauge().value()));

    relay.observed(new OutboxRelay.Backlog(7, 42.5));

    String text = meters.scrape();
    assertTrue(text.contains("relay_outbox_pending{service=\"relay\"} 7.0"), text);
    assertTrue(text.contains("relay_outbox_oldest_seconds{service=\"relay\"} 42.5"), text);
    double age =
        System.currentTimeMillis() / 1000.0
            - meters.get("relay.last.success.timestamp").gauge().value();
    assertTrue(age >= 0 && age < 60, "нас " + age);
    assertTrue(text.contains("relay_last_success_timestamp_seconds{service=\"relay\"}"), text);
  }
}
