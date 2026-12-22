package mn.nomada.stream.sink;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.util.Properties;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/** Sink-ийн ганц PostgreSQL холболт: эвдэрвэл хааж, дараагийн багцад дахин нээнэ. */
public final class PgSession implements AutoCloseable {

  /** Шинэ холболт нээнэ (тестэд солино). */
  @FunctionalInterface
  public interface ConnectionFactory {
    Connection open() throws SQLException;
  }

  private static final Logger LOG = LoggerFactory.getLogger(PgSession.class);

  private final ConnectionFactory connections;
  private @Nullable Connection connection;

  public PgSession(ConnectionFactory connections) {
    this.connections = connections;
  }

  public static ConnectionFactory jdbc(String url, String user, String password, String app) {
    Properties p = new Properties();
    p.setProperty("user", user);
    p.setProperty("password", password);
    p.setProperty("ApplicationName", app);
    p.setProperty("connectTimeout", "10");
    p.setProperty("socketTimeout", "30");
    p.setProperty("tcpKeepAlive", "true");
    // PgBouncer (transaction mode)-д server-side prepared statement-гүй.
    p.setProperty("prepareThreshold", "0");
    return () -> DriverManager.getConnection(url, p);
  }

  public Connection get() throws SQLException {
    Connection c = connection;
    if (c == null || c.isClosed()) {
      c = connections.open();
      c.setAutoCommit(false);
      connection = c;
    }
    return c;
  }

  /** Transaction-ыг буцааж, холболтыг хаяна. */
  public void reset() {
    Connection c = connection;
    connection = null;
    if (c != null) {
      try (c) {
        c.rollback();
      } catch (SQLException e) {
        LOG.debug("холболт хаах", e);
      }
    }
  }

  /** Дахин оролдоход өөрчлөгдөхгүй алдаа: буруу утга (22), хязгаарлалт (23). */
  public static boolean isDataError(SQLException e) {
    String state = e.getSQLState();
    return state != null && (state.startsWith("22") || state.startsWith("23"));
  }

  @Override
  public void close() {
    reset();
  }
}
