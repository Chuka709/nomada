package mn.nomada.stream.relay;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.sql.Array;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Transactional outbox → Kafka (docs/02, ADR-0011). Нэг transaction-д: нийтлээгүй мөрүүдийг {@code
 * id}-ийн дарааллаар түгжиж ({@code FOR UPDATE}) уншина → Kafka руу дарааллаар илгээж бүгд
 * баталгаажтал хүлээнэ → {@code published_at} тавиад commit.
 *
 * <ul>
 *   <li>At-least-once: Kafka баталсны дараа commit амжилтгүй бол дахин илгээнэ — compacted topic-д
 *       хор хөнөөлгүй (сүүлийнх нь үлдэнэ).
 *   <li>Дараалал: нэг түлхүүрийн мөрүүд commit-ийн дарааллаар id авдаг (бичигч түгждэг — {@code
 *       app.emit_unit_groups}), relay id-ийн дарааллаар, idempotent producer нэг partition-д
 *       дарааллыг хадгална.
 *   <li>{@code SKIP LOCKED} биш: хоёр дахь relay эхнийх commit хийтэл хүлээнэ, тиймээс зэрэг
 *       ажиллавал ч дараалал эвдрэхгүй (зөвхөн нэг нь ажиллана).
 * </ul>
 */
public final class OutboxRelay implements AutoCloseable {

  private static final Logger LOG = LoggerFactory.getLogger(OutboxRelay.class);
  private static final ObjectMapper JSON = new ObjectMapper();

  static final String SELECT_SQL =
      """
      SELECT id, topic, message_key, payload, headers::text
        FROM outbox
       WHERE published_at IS NULL
       ORDER BY id
       LIMIT ?
         FOR UPDATE\
      """;
  static final String MARK_SQL = "UPDATE outbox SET published_at = now() WHERE id = ANY (?)";
  static final String BACKLOG_SQL =
      """
      SELECT count(*), coalesce(extract(epoch FROM now() - min(created_at)), 0)
        FROM outbox
       WHERE published_at IS NULL\
      """;

  /** Outbox-ийн нэг мөр. {@code payload == null} нь tombstone. */
  @SuppressWarnings("ArrayRecordComponent")
  public record Row(
      long id, String topic, String key, byte @Nullable [] payload, Map<String, String> headers) {}

  /** Нийтлээгүй мөрийн тоо ба хамгийн хуучных нь нас (сек). */
  public record Backlog(long count, double oldestAgeSec) {}

  /** Kafka (эсвэл тестийн хуурамч). */
  public interface Publisher {
    CompletableFuture<?> send(Row row);

    void flush();
  }

  /** JDBC холболт (autoCommit=false болгоно). */
  public interface ConnectionFactory {
    Connection open() throws SQLException;
  }

  private final ConnectionFactory connections;
  private final Publisher publisher;
  private final int batchSize;
  private final Duration sendTimeout;
  private final int queryTimeoutSec;
  private @Nullable Connection connection;

  public OutboxRelay(
      ConnectionFactory connections,
      Publisher publisher,
      int batchSize,
      Duration sendTimeout,
      Duration queryTimeout) {
    if (batchSize < 1) {
      throw new IllegalArgumentException("batchSize < 1");
    }
    this.connections = connections;
    this.publisher = publisher;
    this.batchSize = batchSize;
    this.sendTimeout = sendTimeout;
    this.queryTimeoutSec = (int) Math.max(1, queryTimeout.toSeconds());
  }

  /**
   * Нэг багц. Буцаах утга: нийтэлсэн мөрийн тоо ({@code < batchSize} бол одоохондоо дахиж алга).
   * Алдаа гарвал rollback хийж (мөрүүд нийтлээгүй хэвээр) шиднэ; холболтын алдаанд дараагийн удаа
   * дахин холбогдоно.
   */
  public int runOnce() throws Exception {
    Connection c = connection();
    try {
      List<Row> rows = select(c);
      if (rows.isEmpty()) {
        c.commit();
        return 0;
      }
      List<CompletableFuture<?>> sends = new ArrayList<>(rows.size());
      for (Row row : rows) {
        sends.add(publisher.send(row));
      }
      publisher.flush();
      CompletableFuture.allOf(sends.toArray(CompletableFuture[]::new))
          .get(sendTimeout.toMillis(), TimeUnit.MILLISECONDS);
      mark(c, rows);
      c.commit();
      return rows.size();
    } catch (Exception e) {
      rollbackQuietly(c);
      if (e instanceof SQLException) {
        closeConnection();
      }
      throw e;
    }
  }

  /** Хоцролын хэмжилт (docs/12): тусдаа, түгжээгүй уншилт. */
  public Backlog backlog() throws SQLException {
    Connection c = connection();
    try (PreparedStatement ps = c.prepareStatement(BACKLOG_SQL)) {
      ps.setQueryTimeout(queryTimeoutSec);
      try (ResultSet rs = ps.executeQuery()) {
        rs.next();
        Backlog b = new Backlog(rs.getLong(1), rs.getDouble(2));
        c.commit();
        return b;
      }
    } catch (SQLException e) {
      rollbackQuietly(c);
      closeConnection();
      throw e;
    }
  }

  private List<Row> select(Connection c) throws SQLException {
    List<Row> rows = new ArrayList<>();
    try (PreparedStatement ps = c.prepareStatement(SELECT_SQL)) {
      ps.setQueryTimeout(queryTimeoutSec);
      ps.setInt(1, batchSize);
      try (ResultSet rs = ps.executeQuery()) {
        while (rs.next()) {
          rows.add(
              new Row(
                  rs.getLong(1),
                  rs.getString(2),
                  rs.getString(3),
                  rs.getBytes(4),
                  headers(rs.getLong(1), rs.getString(5))));
        }
      }
    }
    return rows;
  }

  private void mark(Connection c, List<Row> rows) throws SQLException {
    Long[] ids = new Long[rows.size()];
    for (int i = 0; i < ids.length; i++) {
      ids[i] = rows.get(i).id();
    }
    Array array = c.createArrayOf("bigint", ids);
    try (PreparedStatement ps = c.prepareStatement(MARK_SQL)) {
      ps.setQueryTimeout(queryTimeoutSec);
      ps.setArray(1, array);
      int updated = ps.executeUpdate();
      if (updated != rows.size()) {
        // FOR UPDATE-ээр түгжсэн тул болохгүй — болбол дараалал/давхардлын баталгаа эвдэрсэн гэсэн
        // үг.
        throw new SQLException(
            "outbox: " + updated + "/" + rows.size() + " мөрөнд published_at тавигдлаа");
      }
    } finally {
      array.free();
    }
  }

  /** Сангийн {@code headers} (jsonb object) → Kafka header. String биш утгыг JSON текстээр. */
  static Map<String, String> headers(long id, @Nullable String json) {
    if (json == null || json.isEmpty() || json.equals("{}")) {
      return Map.of();
    }
    try {
      JsonNode node = JSON.readTree(json);
      Map<String, String> out = new LinkedHashMap<>();
      for (Map.Entry<String, JsonNode> e : node.properties()) {
        out.put(
            e.getKey(), e.getValue().isTextual() ? e.getValue().asText() : e.getValue().toString());
      }
      return out;
    } catch (Exception e) {
      // CHECK (jsonb_typeof = 'object') тул болохгүй; болбол мөрийг header-гүй нийтэлнэ.
      LOG.warn("outbox {}: headers задарсангүй — header-гүй илгээнэ: {}", id, e.toString());
      return Map.of();
    }
  }

  private Connection connection() throws SQLException {
    Connection c = connection;
    if (c == null) {
      c = connections.open();
      c.setAutoCommit(false);
      connection = c;
    }
    return c;
  }

  private static void rollbackQuietly(Connection c) {
    try {
      c.rollback();
    } catch (SQLException e) {
      LOG.debug("rollback: {}", e.toString());
    }
  }

  private void closeConnection() {
    Connection c = connection;
    connection = null;
    if (c != null) {
      try {
        c.close();
      } catch (SQLException e) {
        LOG.debug("close: {}", e.toString());
      }
    }
  }

  @Override
  public void close() {
    closeConnection();
  }
}
