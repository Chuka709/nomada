package mn.nomada.stream.relay;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertThrows;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * Жинхэнэ PostgreSQL (compose-ийн image) + жинхэнэ migration: relay нь {@code gps_relay}-ийн гишүүн
 * login-оор (production-тэй адил эрхээр) бүх tenant-ийн мөрийг уншиж, {@code published_at} тавина.
 */
@Testcontainers(disabledWithoutDocker = true)
class OutboxRelayIntegrationTest {

  private static final String T1 = "a1000000-0000-7000-8000-000000000001";
  private static final String T2 = "a2000000-0000-7000-8000-000000000002";

  /** Relay-д хэрэгтэй migration (postgis, tenants, outbox). Бусад нь relay-д хамааралгүй. */
  private static final List<String> MIGRATIONS =
      List.of(
          "20261213000100_base.sql",
          "20261213000200_tenants_units.sql",
          "20261213000400_outbox.sql");

  @Container
  static final GenericContainer<?> PG =
      new GenericContainer<>("postgis/postgis:17-3.6")
          .withEnv("POSTGRES_USER", "gps")
          .withEnv("POSTGRES_PASSWORD", "gps")
          .withEnv("POSTGRES_DB", "gps")
          .withExposedPorts(5432)
          // postgis image эхлээд түр сервер асааж extension үүсгээд дахин асдаг — хоёр дахь
          // «ready».
          .waitingFor(Wait.forLogMessage(".*database system is ready to accept connections.*", 2))
          .withStartupTimeout(Duration.ofMinutes(3));

  private static String url() {
    return "jdbc:postgresql://" + PG.getHost() + ":" + PG.getMappedPort(5432) + "/gps";
  }

  private static Connection owner() throws SQLException {
    return DriverManager.getConnection(url(), "gps", "gps");
  }

  private static Connection relayLogin() throws SQLException {
    return DriverManager.getConnection(url(), "relay_test", "relay_test");
  }

  @BeforeAll
  static void migrate() throws Exception {
    try (Connection c = owner();
        Statement s = c.createStatement()) {
      for (String name : MIGRATIONS) {
        String sql =
            Files.readString(Path.of("../db/postgres/migrations", name), StandardCharsets.UTF_8);
        int up = sql.indexOf("-- migrate:up");
        int down = sql.indexOf("-- migrate:down");
        s.execute(sql.substring(up, down));
      }
      s.execute("CREATE ROLE relay_test LOGIN PASSWORD 'relay_test'");
      s.execute("GRANT gps_relay TO relay_test");
      s.execute(
          "INSERT INTO tenants (id, name, unit_limit) VALUES ('"
              + T1
              + "', 't1', 5), ('"
              + T2
              + "', 't2', 5)");
    }
  }

  @BeforeEach
  void clean() throws Exception {
    try (Connection c = owner();
        Statement s = c.createStatement()) {
      s.execute("DELETE FROM outbox");
    }
  }

  private static void insert(String tenant, String key, byte @Nullable [] payload, String headers)
      throws SQLException {
    try (Connection c = owner();
        var ps =
            c.prepareStatement(
                "INSERT INTO outbox (tenant_id, topic, message_key, payload, headers)"
                    + " VALUES (?::uuid, 'device.registry', ?, ?, ?::jsonb)")) {
      ps.setString(1, tenant);
      ps.setString(2, key);
      ps.setBytes(3, payload);
      ps.setString(4, headers);
      ps.executeUpdate();
    }
  }

  private static long pending() throws SQLException {
    try (Connection c = owner();
        Statement s = c.createStatement();
        ResultSet rs = s.executeQuery("SELECT count(*) FROM outbox WHERE published_at IS NULL")) {
      rs.next();
      return rs.getLong(1);
    }
  }

  /** Илгээсэн мөрүүдийг цуглуулна; {@code fail} бол алдаатай future буцаана. */
  private static final class FakePublisher implements OutboxRelay.Publisher {
    final List<OutboxRelay.Row> sent = new ArrayList<>();
    boolean fail;

    @Override
    public CompletableFuture<?> send(OutboxRelay.Row row) {
      if (fail) {
        return CompletableFuture.failedFuture(new IllegalStateException("kafka down"));
      }
      sent.add(row);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public void flush() {}
  }

  private static OutboxRelay relay(FakePublisher publisher, int batch) {
    return new OutboxRelay(
        OutboxRelayIntegrationTest::relayLogin,
        publisher,
        batch,
        Duration.ofSeconds(5),
        Duration.ofSeconds(5));
  }

  @Test
  void publishesAllTenantsInIdOrderWithTombstonesAndHeaders() throws Exception {
    insert(T1, "k1", new byte[] {1, 2}, "{\"trace\":\"abc\",\"n\":3}");
    insert(T2, "k2", null, "{}");
    insert(T1, "k1", new byte[] {3}, "{}");
    FakePublisher publisher = new FakePublisher();
    try (OutboxRelay relay = relay(publisher, 100)) {
      assertEquals(3, relay.runOnce());
      assertEquals(0, relay.runOnce());
      assertEquals(new OutboxRelay.Backlog(0, 0), relay.backlog());
    }
    assertEquals(
        List.of("k1", "k2", "k1"), publisher.sent.stream().map(OutboxRelay.Row::key).toList());
    assertArrayEquals(new byte[] {1, 2}, publisher.sent.get(0).payload());
    assertEquals(Map.of("trace", "abc", "n", "3"), publisher.sent.get(0).headers());
    assertNull(publisher.sent.get(1).payload());
    assertEquals("device.registry", publisher.sent.get(1).topic());
    assertEquals(0, pending());
  }

  @Test
  void batchLimitKeepsTheRestForNextRound() throws Exception {
    for (int i = 0; i < 3; i++) {
      insert(T1, "k" + i, new byte[] {(byte) i}, "{}");
    }
    FakePublisher publisher = new FakePublisher();
    try (OutboxRelay relay = relay(publisher, 2)) {
      assertEquals(2, relay.runOnce());
      assertEquals(1, pending());
      assertEquals(1, relay.backlog().count());
      assertEquals(1, relay.runOnce());
    }
    assertEquals(
        List.of("k0", "k1", "k2"), publisher.sent.stream().map(OutboxRelay.Row::key).toList());
  }

  @Test
  void kafkaFailureLeavesRowsUnpublishedAndRetrySucceeds() throws Exception {
    insert(T1, "k1", new byte[] {1}, "{}");
    FakePublisher publisher = new FakePublisher();
    publisher.fail = true;
    try (OutboxRelay relay = relay(publisher, 100)) {
      assertThrows(Exception.class, relay::runOnce);
      assertEquals(1, pending());
      publisher.fail = false;
      assertEquals(1, relay.runOnce());
    }
    assertEquals(0, pending());
  }

  @Test
  void reconnectsAfterConnectionLoss() throws Exception {
    insert(T1, "k1", new byte[] {1}, "{}");
    FakePublisher publisher = new FakePublisher();
    try (OutboxRelay relay = relay(publisher, 100)) {
      assertEquals(1, relay.runOnce());
      try (Connection c = owner();
          Statement s = c.createStatement()) {
        s.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename = 'relay_test'");
      }
      insert(T1, "k2", new byte[] {2}, "{}");
      assertThrows(SQLException.class, relay::runOnce);
      assertEquals(1, relay.runOnce());
    }
    assertEquals(0, pending());
  }

  @Test
  void relayLoginCannotTouchOtherTables() throws Exception {
    try (Connection c = relayLogin();
        Statement s = c.createStatement()) {
      SQLException e =
          assertThrows(SQLException.class, () -> s.executeQuery("SELECT count(*) FROM tenants"));
      assertEquals("42501", e.getSQLState());
    }
  }
}
