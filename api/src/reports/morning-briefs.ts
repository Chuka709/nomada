// Өглөөний товч мэдээ (ADR-0050): цаг нь болсон хүмүүсийг дараалалд нэмнэ, `notify` илгээнэ. Сүүлийн хоногт мессеж ирүүлсэн
// машиныг ClickHouse-оос уншина: PostgreSQL-д сүүлд ирсэн цаг байхгүй.
import { z } from 'zod';
import type { ClickHouseClient } from '../clickhouse/clickhouse-client';

const EVERY_MS = 60_000;

export interface BriefsDb {
  briefTenants(): Promise<string[]>;
  /** `heard` null: шалгаж чадсангүй. Буцаах: дараалалд нэмсэн тоо. */
  queueBriefs(tenant: string, heard: string[] | null): Promise<number>;
}

// ORDER BY (tenant_id, unit_id, received_at), өдрөөр хуваагдсан: нэг байгууллагын хоёр өдрийн хэсгийг л уншина.
const HEARD_SQL = `SELECT DISTINCT unit_id FROM raw_packets
 WHERE tenant_id = {tenant:UUID} AND received_at >= now64(3) - INTERVAL 1 DAY FORMAT JSONEachRow`;
const HeardRow = z.object({ unit_id: z.uuid() });

export async function queueBriefs(
  db: BriefsDb,
  ch: Pick<ClickHouseClient, 'query'>,
  o: { log: (level: 'info' | 'warn', text: string) => void; describe: (err: unknown) => string },
  signal?: AbortSignal,
): Promise<number> {
  let n = 0;
  for (const tenant of await db.briefTenants()) {
    signal?.throwIfAborted();
    // Нэг байгууллагын алдаа бусдынхыг зогсоохгүй.
    try {
      const heard = await ch.query(HEARD_SQL, { tenant }, HeardRow, signal).catch((err: unknown) => {
        signal?.throwIfAborted();
        o.log('warn', `өглөөний мэдээ: машинууд холбоотой эсэхийг шалгаж чадсангүй: ${o.describe(err)}`);
        return null;
      });
      n += await db.queueBriefs(tenant, heard && heard.map((r) => r.unit_id));
    } catch (err) {
      signal?.throwIfAborted();
      o.log('warn', `өглөөний мэдээг дараалалд нэмж чадсангүй: ${o.describe(err)}`);
    }
  }
  return n;
}

export function startBriefs(
  db: BriefsDb,
  ch: Pick<ClickHouseClient, 'query'>,
  o: { log: (level: 'info' | 'warn', text: string) => void; describe: (err: unknown) => string },
): { stop(): Promise<void> } {
  const ctl = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const run = async (): Promise<void> => {
    try {
      const n = await queueBriefs(db, ch, o, ctl.signal);
      if (n > 0) o.log('info', `өглөөний мэдээ: ${String(n)} хүн`);
    } catch (err) {
      if (!ctl.signal.aborted) o.log('warn', `өглөөний мэдээг шалгаж чадсангүй: ${o.describe(err)}`);
    }
    if (ctl.signal.aborted) return;
    timer = setTimeout(() => {
      running = run();
    }, EVERY_MS);
  };
  let running = run();
  return {
    async stop() {
      ctl.abort();
      clearTimeout(timer);
      await running;
    },
  };
}
