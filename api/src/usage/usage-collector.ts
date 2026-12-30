// Байгууллага бүрийн хэрэглээг өдрөөр нэгтгэнэ (M09): мессежийг ClickHouse-ийн raw_packets-аас, бусдыг PostgreSQL-ээс.
// `reports` процесст цаг тутам: зогссон хугацааг дараагийн удаад нөхнө, давтахад тоо нэмэгдэхгүй.
import { z } from 'zod';
import type { ClickHouseClient } from '../clickhouse/clickhouse-client';

const EVERY_MS = 60 * 60_000;
/** Амжилтгүй бол: сан, ClickHouse түр унасан байж болно. */
const RETRY_MS = 5 * 60_000;

export interface UsageDay {
  day: string;
  from_at: Date;
  to_at: Date;
}
const MessageRow = z.object({ tenant_id: z.uuid(), messages: z.number(), units: z.number() });
export type MessageRow = z.infer<typeof MessageRow>;
export interface UsageDb {
  usageDays(): Promise<UsageDay[]>;
  saveUsage(day: string, messages: MessageRow[]): Promise<number>;
}

// raw_packets өдрөөр хуваагддаг: нэг өдөрт хоёр хуваалт, гурван багана л уншина. Дахин илгээсэн багцыг нэгтгэх (FINAL)
// шаардлагагүй: ховор, дараагийн тооцоонд засагдана.
const MESSAGES_SQL = `SELECT tenant_id, toUInt32(count()) AS messages, toUInt32(uniqExact(unit_id)) AS units
  FROM raw_packets
 WHERE received_at >= fromUnixTimestamp64Milli({from:Int64}) AND received_at < fromUnixTimestamp64Milli({to:Int64})
 GROUP BY tenant_id FORMAT JSONEachRow`;

export async function collectUsage(db: UsageDb, ch: ClickHouseClient, signal?: AbortSignal): Promise<number> {
  const days = await db.usageDays();
  // Эртнээс нь: дунд нь тасарвал бичсэнээсээ үргэлжилнэ.
  for (const d of days) {
    signal?.throwIfAborted();
    const params = { from: String(d.from_at.getTime()), to: String(d.to_at.getTime()) };
    await db.saveUsage(d.day, await ch.query(MESSAGES_SQL, params, MessageRow, signal));
  }
  return days.length;
}

export interface UsageCollector {
  /** Сүүлд бүтэн дууссан цаг (секунд); 0 — асаад хараахан дуусаагүй. */
  lastSuccess(): number;
  stop(): Promise<void>;
}

export function startUsageCollector(
  db: UsageDb,
  ch: ClickHouseClient,
  o: { log: (level: 'info' | 'warn', text: string) => void; describe: (err: unknown) => string },
): UsageCollector {
  const ctl = new AbortController();
  let last = 0;
  let timer: NodeJS.Timeout | undefined;
  const run = async (): Promise<void> => {
    let next = EVERY_MS;
    try {
      const n = await collectUsage(db, ch, ctl.signal);
      last = Math.floor(Date.now() / 1000);
      if (n > 2) o.log('info', `хэрэглээ: ${String(n)} өдрийг тооцлоо`);
    } catch (err) {
      if (ctl.signal.aborted) return;
      next = RETRY_MS;
      o.log('warn', `хэрэглээ тооцож чадсангүй: ${o.describe(err)}`);
    }
    if (ctl.signal.aborted) return;
    timer = setTimeout(() => {
      running = run();
    }, next);
  };
  let running = run();
  return {
    lastSuccess: () => last,
    async stop() {
      ctl.abort();
      clearTimeout(timer);
      await running;
    },
  };
}
