package mn.nomada.stream.sink;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.util.List;
import java.util.stream.Stream;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;

/** Бүх migration-тай PostgreSQL контейнер, анхааруулга, маршрутын sink-ийн эрхтэй login-ууд. */
public final class PgTestDb {

  private PgTestDb() {}

  public static GenericContainer<?> container() {
    return new GenericContainer<>("postgis/postgis:17-3.6")
        .withEnv("POSTGRES_USER", "gps")
        .withEnv("POSTGRES_PASSWORD", "gps")
        .withEnv("POSTGRES_DB", "gps")
        .withExposedPorts(5432)
        .waitingFor(Wait.forLogMessage(".*database system is ready to accept connections.*", 2))
        .withStartupTimeout(Duration.ofMinutes(3));
  }

  private static String url(GenericContainer<?> pg) {
    return "jdbc:postgresql://" + pg.getHost() + ":" + pg.getMappedPort(5432) + "/gps";
  }

  public static void owner(GenericContainer<?> pg, String sql) throws SQLException {
    try (Connection c = DriverManager.getConnection(url(pg), "gps", "gps");
        Statement s = c.createStatement()) {
      s.execute(sql);
    }
  }

  public static String one(GenericContainer<?> pg, String sql) throws SQLException {
    try (Connection c = DriverManager.getConnection(url(pg), "gps", "gps");
        Statement s = c.createStatement();
        ResultSet rs = s.executeQuery(sql)) {
      rs.next();
      return String.valueOf(rs.getString(1));
    }
  }

  public static void migrate(GenericContainer<?> pg) throws IOException, SQLException {
    owner(
        pg,
        Files.readString(
            Path.of("../db/postgres/bootstrap/session_lockdown.sql"), StandardCharsets.UTF_8));
    List<Path> files;
    try (Stream<Path> list = Files.list(Path.of("../db/postgres/migrations"))) {
      files = list.filter(p -> p.toString().endsWith(".sql")).sorted().toList();
    }
    for (Path file : files) {
      String sql = Files.readString(file, StandardCharsets.UTF_8);
      owner(pg, sql.substring(sql.indexOf("-- migrate:up"), sql.indexOf("-- migrate:down")));
    }
    owner(
        pg,
        "CREATE ROLE sink_test LOGIN PASSWORD 'sink_test'; GRANT gps_alert_sink TO sink_test;"
            + "CREATE ROLE route_test LOGIN PASSWORD 'sink_test'; GRANT gps_route_sink TO route_test");
  }

  /** {@code login}: sink_test (анхааруулга) | route_test (маршрут). */
  public static PgSession.ConnectionFactory login(GenericContainer<?> pg, String login) {
    return PgSession.jdbc(url(pg), login, "sink_test", "test");
  }
}
