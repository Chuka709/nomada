// Байгууллагын бүх өгөгдлийг багцлагч (M09): хүснэгтүүд, байршлын түүхийг шахаж объект санд хэсгээр хийнэ. Тасарвал дууссан
// файлаас үргэлжлүүлнэ. `reports` процесст, тайлангийн дарааллаас тусдаа, нэг дор нэг багц.
import { promisify } from 'node:util';
import { constants, deflateRaw } from 'node:zlib';
import { z } from 'zod';
import { type ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import type { DataExportsDb, ExportJob, ExportOutcome } from '../db/data-exports-db';
import { addDays, Zone } from '../reports/zone';
import { type ObjectStorage, StorageUnavailableError } from '../storage/object-storage';
import { DATASETS, dataHead, dataLine, folderNames, KML_HEAD, KML_TAIL, placemark, readme } from './datasets';
import { nextCrc } from './zip-stream';

const pack = promisify(deflateRaw);
const HEARTBEAT_MS = 10_000;
const PAGE = 1_000;
/** Нэг уншилтын мөр: мөр бүр параметртэйгээ хэдэн зуун байт. */
const SLICE_ROWS = 100_000;
const PART_BYTES = 8 * 1024 * 1024;

export const exportPrefix = (tenant: string, id: string): string => `exports/${tenant}/${id}/`;

const DAYS_SQL = `SELECT toString(toDate(device_time, {tz:String})) AS day, toUInt32(count()) AS n FROM positions
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID} GROUP BY day ORDER BY day FORMAT JSONEachRow`;
const Day = z.object({ day: z.string(), n: z.number() });
const inner = (map: string): string => `substring(toJSONString(${map}), 2, length(toJSONString(${map})) - 2)`;
const TIME = (col: string): string => `formatDateTime(${col}, '%Y-%m-%d %H:%i:%S', {tz:String})`;
const HISTORY = [
  ['Цаг', TIME('device_time')],
  ['Хүлээн авсан', TIME('server_time')],
  ['Өргөрөг', "if(has_position, toString(latitude), '')"],
  ['Уртраг', "if(has_position, toString(longitude), '')"],
  ['Өндөр, м', "ifNull(toString(altitude_m), '')"],
  ['Хурд, км/ц', "ifNull(toString(speed_kmh), '')"],
  ['Чиглэл', "ifNull(toString(course_deg), '')"],
  ['Хиймэл дагуул', "ifNull(toString(satellites), '')"],
  ['HDOP', "ifNull(toString(hdop), '')"],
  ['Байршил хүчинтэй', "if(valid, 'тийм', 'үгүй')"],
  ['Чанар', 'toString(quality)'],
  ['Асаалт', "multiIf(ignition IS NULL, '', ignition = true, 'асаалттай', 'унтраалттай')"],
  ['Параметр', `concat('{', arrayStringConcat(arrayFilter(x -> x != '', [${['params_int', 'params_float', 'params_str'].map(inner).join(', ')}]), ','), '}')`],
] as const;
// Sink-ийн давхардал merge-ээс өмнө харагдаж болно.
const HISTORY_SQL = `SELECT ${HISTORY.map(([, sql]) => sql).join(', ')} FROM positions
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
   AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
 ORDER BY device_time, dedupe_hash LIMIT 1 BY device_time, dedupe_hash
 FORMAT CSV SETTINGS output_format_csv_crlf_end_of_line = 1`;

/** Нэг сарын өдрүүдийг уншилтын хэсэг болгоно: [эхний өдөр, сүүлийн өдөр]. */
export function slices(days: readonly { day: string; n: number }[], max = SLICE_ROWS): Map<string, [string, string][]> {
  const months = new Map<string, [string, string][]>();
  let rows = 0;
  for (const { day, n } of days) {
    const month = day.slice(0, 7);
    const list = months.get(month) ?? [];
    const last = list.at(-1);
    if (last && rows + n <= max) {
      last[1] = day;
      rows += n;
    } else {
      list.push([day, day]);
      rows = n;
    }
    months.set(month, list);
  }
  return months;
}

interface Io {
  db: DataExportsDb;
  ch: ClickHouseClient;
  storage: ObjectStorage;
}

export async function runExport(job: ExportJob, io: Io, signal: AbortSignal, onUnits: (n: number) => void): Promise<void> {
  const zone = new Zone(job.timezone);
  const done = await io.db.slots(job);
  let seq = 0;
  const file = async (slot: string, name: string, body: AsyncIterable<string | Buffer>): Promise<void> => {
    if (done.has(slot)) return;
    const parts: string[] = [];
    let chunks: Buffer[] = [];
    let waiting = 0;
    const f = { name, crc: 0, size: 0, packed: 0, parts };
    const flush = async (): Promise<void> => {
      const key = `${exportPrefix(job.tenant_id, job.id)}${String(job.attempt)}-${String(seq++)}`;
      await io.storage.put(key, Buffer.concat(chunks), 'application/octet-stream');
      parts.push(key);
      chunks = [];
      waiting = 0;
    };
    const add = async (raw: Buffer, finishFlush: number): Promise<void> => {
      f.crc = nextCrc(raw, f.crc);
      f.size += raw.length;
      const b = await pack(raw, { finishFlush });
      f.packed += b.length;
      chunks.push(b);
      waiting += b.length;
    };
    for await (const x of body) {
      signal.throwIfAborted();
      await add(typeof x === 'string' ? Buffer.from(x, 'utf8') : x, constants.Z_SYNC_FLUSH);
      if (waiting >= PART_BYTES) await flush();
    }
    await add(Buffer.alloc(0), constants.Z_FINISH);
    await flush();
    signal.throwIfAborted();
    await io.db.addFile(job, slot, f);
  };
  const pages = async function* (set: string): AsyncGenerator<Record<string, unknown>[]> {
    let after: string | null = null;
    for (;;) {
      signal.throwIfAborted();
      const rows = await io.db.rows(job, set, after, PAGE);
      if (rows.length > 0) yield rows.map((r) => r.data);
      if (rows.length < PAGE) return;
      after = rows.at(-1)?.id ?? null;
    }
  };

  await file('readme', 'Уншина уу.txt', one(`\uFEFF${readme(job.tenant_name, zone.text(job.created_at.getTime()), job.timezone)}`));
  for (const d of DATASETS) {
    await file(`table:${d.key}`, d.file, (async function* () {
      yield dataHead(d.columns);
      for await (const rows of pages(d.key)) yield rows.map((r) => dataLine(r, d.columns, zone)).join('');
    })());
  }
  await file('geofences', 'Геозон.kml', (async function* () {
    yield KML_HEAD;
    for await (const rows of pages('geofences')) yield rows.map(placemark).join('');
    yield KML_TAIL;
  })());

  const units: { id: string; name: string }[] = [];
  for await (const rows of pages('units')) for (const r of rows) units.push({ id: String(r['id']), name: String(r['name']) });
  const folders = folderNames(units);
  for (const [i, u] of units.entries()) {
    const ref = { tenant: job.tenant_id, unit: u.id, tz: job.timezone };
    const days = await io.ch.query(DAYS_SQL, ref, Day, signal);
    for (const [month, list] of slices(days)) {
      await file(`history:${u.id}:${month}`, `Байршлын түүх/${folders.get(u.id) ?? u.id}/${month}.csv`, (async function* () {
        yield `\uFEFF${HISTORY.map(([label]) => `"${label}"`).join(',')}\r\n`;
        for (const [from, to] of list) {
          yield await io.ch.bytes(HISTORY_SQL, { ...ref, from: String(zone.startOf(from)), to: String(zone.startOf(addDays(to, 1))) }, signal);
        }
      })());
    }
    onUnits(i + 1);
  }
}

// eslint-disable-next-line @typescript-eslint/require-await
async function* one(text: string): AsyncGenerator<string> {
  yield text;
}

/** Процесс унтарч байна: багцыг алдаанд тооцохгүй, дараагийнх нь шууд үргэлжлүүлнэ. */
class Shutdown extends Error {}
class LeaseLost extends Error {}

export interface Exporter {
  readonly counts: Readonly<Record<'done' | 'queued' | 'failed' | 'stale', number>>;
  cleanup(): Promise<void>;
  stop(): Promise<void>;
}

export function startExporter(io: Io, o: { pollMs: number; log: (level: 'info' | 'warn', text: string) => void; describe: (err: unknown) => string }): Exporter {
  const counts = { done: 0, queued: 0, failed: 0, stale: 0 };
  const stop = new AbortController();
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      if (stop.signal.aborted) {
        resolve();
        return;
      }
      const end = (): void => {
        clearTimeout(t);
        stop.signal.removeEventListener('abort', end);
        resolve();
      };
      const t = setTimeout(end, ms);
      stop.signal.addEventListener('abort', end);
    });

  const work = async (job: ExportJob): Promise<void> => {
    const ctl = new AbortController();
    const signal = AbortSignal.any([stop.signal, ctl.signal]);
    let units = 0;
    const beat = setInterval(() => {
      io.db.progress(job, units).then(
        (alive) => {
          if (!alive) ctl.abort(new LeaseLost());
        },
        // Сан түр унавал түрээс (2 мин) дуустал үргэлжилнэ.
        () => undefined,
      );
    }, HEARTBEAT_MS);
    let outcome: ExportOutcome = 'done';
    try {
      await runExport(job, io, signal, (n) => {
        units = n;
      });
    } catch (caught) {
      const err: unknown = signal.aborted ? signal.reason : caught;
      if (err instanceof Shutdown) outcome = 'release';
      else {
        // Сангийн алдаа (холболт, хугацаа) ч түр: таван удаа дараалан бол сан өөрөө бүтэлгүйтсэнд тооцно.
        const known = [ClickHouseUnavailableError, StorageUnavailableError].some((T) => err instanceof T) || (err as { code?: unknown }).code !== undefined;
        outcome = known ? 'retry' : 'failed';
        o.log('warn', `өгөгдлийн багц ${job.id}: ${err instanceof LeaseLost ? 'түрээс алдсан' : o.describe(err)}`);
      }
    } finally {
      clearInterval(beat);
    }
    const result = await io.db.finish(job, outcome);
    if (result in counts) counts[result as keyof typeof counts] += 1;
    o.log('info', `өгөгдлийн багц ${job.id}: ${result}`);
  };

  const loop = async (): Promise<void> => {
    let failures = 0;
    while (!stop.signal.aborted) {
      try {
        const job = await io.db.claim();
        if (job) await work(job);
        else await sleep(o.pollMs);
        failures = 0;
      } catch (err) {
        failures += 1;
        o.log('warn', `өгөгдлийн багцын дараалал: ${o.describe(err)}`);
        await sleep(Math.min(o.pollMs * 2 ** failures, 30_000));
      }
    }
  };
  const main = loop();
  return {
    counts,
    async cleanup() {
      for (const e of await io.db.stale(100)) {
        await io.storage.removePrefix(exportPrefix(e.tenant_id, e.id));
        await io.db.clean(e.tenant_id, e.id);
      }
    },
    async stop() {
      stop.abort(new Shutdown());
      await main;
    },
  };
}
