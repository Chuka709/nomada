package mn.nomada.sim.sink;

import java.util.concurrent.atomic.LongAdder;

/** Sink серверийн тоолуур. */
public final class SinkStats {
  final LongAdder active = new LongAdder();
  final LongAdder accepted = new LongAdder();
  final LongAdder logins = new LongAdder();
  final LongAdder packets = new LongAdder();
  final LongAdder records = new LongAdder();
  final LongAdder malformed = new LongAdder();

  public long active() {
    return active.sum();
  }

  public long accepted() {
    return accepted.sum();
  }

  public long logins() {
    return logins.sum();
  }

  public long packets() {
    return packets.sum();
  }

  public long records() {
    return records.sum();
  }

  public long malformed() {
    return malformed.sum();
  }

  @Override
  public String toString() {
    return String.format(
        "холболт %d (нийт %d), нэвтэрсэн %d, пакет %d, бичлэг %d, буруу %d",
        active(), accepted(), logins(), packets(), records(), malformed());
  }
}
