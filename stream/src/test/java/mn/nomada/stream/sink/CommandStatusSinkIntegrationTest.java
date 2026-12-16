package mn.nomada.stream.sink;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;

import com.google.protobuf.Timestamp;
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
import java.util.Objects;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Stream;
import mn.nomada.schemas.device.v1.CommandResultStatus;
import mn.nomada.schemas.device.v1.DeviceCommandResult;
import mn.nomada.stream.Stats;
import mn.nomada.stream.Topics;
import mn.nomada.stream.dlq.Dlq;
import mn.nomada.stream.dlq.RecordingDlqWriter;
import org.apache.kafka.clients.consumer.ConsumerRecord;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * Жинхэнэ PostgreSQL + бүх migration: sink нь {@code gps_command_status}-ийн гишүүн login-оор
 * (production-тэй адил эрхээр) зөвхөн {@code app.apply_command_result()}-ийг дуудна.
 */
@Testcontainers(disabledWithoutDocker = true)
class CommandStatusSinkIntegrationTest {

  private static final String TENANT = "a7000000-0000-7000-8000-000000000001";
  private static final String C1 = "a7000000-0000-7000-8000-000000000501";
  private static final String C2 = "a7000000-0000-7000-8000-000000000502";
  private static final String C3 = "a7000000-0000-7000-8000-000000000503";
  private static final String IMEI = "867000000000001";

  @Container
  static final GenericContainer<?> PG =
      new GenericContainer<>("postgis/postgis:17-3.6")
          .withEnv("POSTGRES_USER", "gps")
          .withEnv("POSTGRES_PASSWORD", "gps")
          .withEnv("POSTGRES_DB", "gps")
          .withExposedPorts(5432)
          .waitingFor(Wait.forLogMessage(".*database system is ready to accept connections.*", 2))
          .withStartupTimeout(Duration.ofMinutes(3));

  private static String url() {
    return "jdbc:postgresql://" + PG.getHost() + ":" + PG.getMappedPort(5432) + "/gps";
  }

  private static Connection owner() throws SQLException {
    return DriverManager.getConnection(url(), "gps", "gps");
  }

  private static Connection sinkLogin() throws SQLException {
    return DriverManager.getConnection(url(), "cs_test", "cs_test");
  }

  @BeforeAll
  static void migrate() throws Exception {
    try (Connection c = owner();
        Statement s = c.createStatement()) {
      // ADR-0008-ийн хаалт (migration 20261213000500 шалгадаг), дараа нь бүх migration дарааллаар.
      s.execute(
          Files.readString(
              Path.of("../db/postgres/bootstrap/session_lockdown.sql"), StandardCharsets.UTF_8));
      List<Path> files;
      try (Stream<Path> list = Files.list(Path.of("../db/postgres/migrations"))) {
        files = list.filter(p -> p.toString().endsWith(".sql")).sorted().toList();
      }
      for (Path file : files) {
        String sql = Files.readString(file, StandardCharsets.UTF_8);
        int up = sql.indexOf("-- migrate:up");
        int down = sql.indexOf("-- migrate:down");
        s.execute(sql.substring(up, down));
      }
      s.execute("CREATE ROLE cs_test LOGIN PASSWORD 'cs_test'");
      s.execute("GRANT gps_command_status TO cs_test");
      s.execute(
          "INSERT INTO tenants (id, name, unit_limit) VALUES ('"
              + TENANT
              + "', 'cmd', 5);"
              + "INSERT INTO units (id, tenant_id, name) VALUES"
              + " ('a7000000-0000-7000-8000-000000000101', '"
              + TENANT
              + "', 'u');"
              + "INSERT INTO devices (id, tenant_id, unit_id, device_identifier, protocol) VALUES"
              + " ('a7000000-0000-7000-8000-000000000201', '"
              + TENANT
              + "', 'a7000000-0000-7000-8000-000000000101', '"
              + IMEI
              + "', 'teltonika');"
              + "INSERT INTO roles (id, tenant_id, builtin, name) VALUES"
              + " ('a7000000-0000-7000-8000-000000000301', '"
              + TENANT
              + "', 'owner', 'o');"
              + "INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access) VALUES"
              + " ('a7000000-0000-7000-8000-000000000401', '"
              + TENANT
              + "', 'o@cmd.test', 'o', 'a7000000-0000-7000-8000-000000000301', 'all');");
    }
  }

  @BeforeEach
  void commands() throws Exception {
    try (Connection c = owner();
        Statement s = c.createStatement()) {
      s.execute("DELETE FROM device_commands");
      for (String id : List.of(C1, C2, C3)) {
        s.execute(
            "INSERT INTO device_commands (id, tenant_id, unit_id, device_id, device_identifier,"
                + " protocol, command, type, text, created_by, expires_at) VALUES ('"
                + id
                + "', '"
                + TENANT
                + "', 'a7000000-0000-7000-8000-000000000101',"
                + " 'a7000000-0000-7000-8000-000000000201', '"
                + IMEI
                + "', 'teltonika', 'location', 'custom', 'getgps',"
                + " 'a7000000-0000-7000-8000-000000000401', now() + interval '1 day')");
      }
    }
  }

  private static long offset;

  private static ConsumerRecord<String, byte[]> record(byte[] value) {
    return new ConsumerRecord<>(Topics.DEVICE_COMMAND_RESULTS, 0, offset++, IMEI, value);
  }

  private static ConsumerRecord<String, byte[]> result(
      String commandId, CommandResultStatus status, long seconds, String response, String error) {
    return record(
        DeviceCommandResult.newBuilder()
            .setCommandId(commandId)
            .setTenantId(TENANT)
            .setUnitId("a7000000-0000-7000-8000-000000000101")
            .setDeviceIdentifier(IMEI)
            .setStatus(status)
            .setAt(Timestamp.newBuilder().setSeconds(seconds))
            .setResponse(response)
            .setError(error)
            .build()
            .toByteArray());
  }

  /** status|sent_at (epoch)|responded_at (epoch)|response|error. */
  private static String row(String id) throws SQLException {
    try (Connection c = owner();
        Statement s = c.createStatement();
        ResultSet rs =
            s.executeQuery(
                "SELECT status || '|' || coalesce(extract(epoch FROM sent_at)::bigint::text, '-')"
                    + " || '|' || coalesce(extract(epoch FROM responded_at)::bigint::text, '-')"
                    + " || '|' || coalesce(response, '-') || '|' || coalesce(error, '-')"
                    + " FROM device_commands WHERE id = '"
                    + id
                    + "'")) {
      rs.next();
      return Objects.requireNonNull(rs.getString(1));
    }
  }

  @Test
  void appliesTransitionsSkipsDuplicatesAndQuarantinesBadRows() throws Exception {
    RecordingDlqWriter dlq = new RecordingDlqWriter();
    Stats stats = new Stats();
    List<ConsumerRecord<String, byte[]>> batch = new ArrayList<>();
    batch.add(result(C1, CommandResultStatus.COMMAND_RESULT_STATUS_SENT, 1000, "", ""));
    batch.add(result(C1, CommandResultStatus.COMMAND_RESULT_STATUS_RESPONDED, 1005, "GPS:1", ""));
    batch.add(result(C1, CommandResultStatus.COMMAND_RESULT_STATUS_SENT, 1000, "", ""));
    batch.add(result(C2, CommandResultStatus.COMMAND_RESULT_STATUS_FAILED, 2000, "", "socket"));
    // Хэт урт хариу (> 4096) — сан татгалзана, бусад мөр бичигдэнэ.
    batch.add(
        result(
            C3, CommandResultStatus.COMMAND_RESULT_STATUS_RESPONDED, 3000, "x".repeat(5000), ""));
    batch.add(
        result(
            "a7000000-0000-7000-8000-000000000599",
            CommandResultStatus.COMMAND_RESULT_STATUS_SENT,
            4000,
            "",
            ""));
    batch.add(record(new byte[] {(byte) 0xff, 0x01, 0x02}));
    batch.add(result("not-a-uuid", CommandResultStatus.COMMAND_RESULT_STATUS_SENT, 5000, "", ""));

    try (CommandStatusSink sink =
        new CommandStatusSink(CommandStatusSinkIntegrationTest::sinkLogin, dlq, stats)) {
      sink.handle(batch);
      // At-least-once: ижил багц дахин ирэхэд юу ч өөрчлөгдөхгүй.
      sink.handle(batch.subList(0, 4));
    }

    assertEquals("responded|1000|1005|GPS:1|-", row(C1));
    assertEquals("failed|2000|-|-|socket", row(C2));
    assertEquals("queued|-|-|-|-", row(C3));
    assertEquals(3, stats.commandResultsApplied.sum());
    assertEquals(1 + 4, stats.commandResultsStale.sum());
    assertEquals(1, stats.commandResultsUnknown.sum());
    List<String> reasons = new ArrayList<>();
    for (var r : dlq.written) {
      assertEquals("command_status", RecordingDlqWriter.header(r.headers(), Dlq.STAGE));
      reasons.add(RecordingDlqWriter.header(r.headers(), Dlq.REASON));
    }
    assertEquals(List.of("protobuf", "invalid_id", "rejected"), reasons);
  }

  @Test
  void connectionFailureFailsTheBatchAndTheRetrySucceeds() throws Exception {
    AtomicInteger opens = new AtomicInteger();
    RecordingDlqWriter dlq = new RecordingDlqWriter();
    Stats stats = new Stats();
    List<ConsumerRecord<String, byte[]>> batch =
        List.of(result(C1, CommandResultStatus.COMMAND_RESULT_STATUS_SENT, 1000, "", ""));
    try (CommandStatusSink sink =
        new CommandStatusSink(
            () -> {
              if (opens.getAndIncrement() == 0) {
                throw new SQLException("connection refused", "08001");
              }
              return sinkLogin();
            },
            dlq,
            stats)) {
      assertThrows(SQLException.class, () -> sink.handle(batch));
      assertEquals("queued|-|-|-|-", row(C1));
      sink.handle(batch);
    }
    assertEquals("sent|1000|-|-|-", row(C1));
    assertEquals(0, dlq.written.size());
  }
}
