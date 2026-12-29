// Дүрмийг өнгөрсөн хугацаанд дахин тооцогч (M02): `reports` процесст, тайлангаас тусдаа дараалал, нэг дор нэг. Эхлээд бүх
// машиныг тооцно, дараа нь машин бүрийг нэг transaction-д шинэчилнэ: тооцоо бүтэлгүйтвэл юу ч өөрчлөгдөхгүй.
import { createHash } from 'node:crypto';
import { type ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import type { AlertRecomputesDb, RecomputedAlert, RecomputeJob, RecomputeSensor } from '../db/alert-recomputes-db';
import { type Episode, evaluateSteps, type Point, usesSignals } from './evaluate';
import { readRulePoints } from './rule-points';
import { unblocked } from './unblocked';

const HEARTBEAT_MS = 2_000;
const DAY_MS = 86_400_000;
/** Цонхны эхэнд машины төлөв (асаалт, зогсолт, завсарлага) мэдэгдсэн байхаар. */
const WARM_UP_MS = DAY_MS;
/** 5 секунд тутам илгээдэг машины 31 хоног ~550 мянга. */
const MAX_POINTS = 1_000_000;
const MAX_ALERTS = 50_000;
const MAX_ZONES = 1000;
const PARALLEL = 2;
const TIMEOUT_MS = 60 * 60_000;

/** `error` нь API-аар хэрэглэгчид очно (OpenAPI `AlertRecompute.error`). */
class Rejected extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
class Shutdown extends Error {}
class Cancelled extends Error {}

/** Stream-ийн `Evaluator.alertId`-тай ижил (UUID v3, нэрийн орон зайгүй): дахин тооцоход ижил үйл явдал ижил id авна. */
export function alertId(rule: string, unit: string, start: number): string {
  const t = Buffer.alloc(8);
  t.writeBigInt64BE(BigInt(start));
  const h = createHash('md5').update(Buffer.from(rule.replaceAll('-', ''), 'hex')).update(t).update(unit, 'utf8').digest();
  h.writeUInt8((h.readUInt8(6) & 0x0f) | 0x30, 6);
  h.writeUInt8((h.readUInt8(8) & 0x3f) | 0x80, 8);
  return h.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}

const iso = (t: number): string => new Date(t).toISOString();

function toAlert(job: RecomputeJob, unit: string, e: Episode, sensors: readonly (RecomputeSensor | undefined)[]): RecomputedAlert {
  const limits = job.rule.conditions.filter((c) => c.type === 'sensor');
  const worst = limits.flatMap((c, i) => {
    const [s, value] = [sensors[i], e.worst[i] ?? null];
    return s && value !== null ? [{ name: s.name, kind: s.kind, unit: s.unit, op: c.op, limit: c.value, value }] : [];
  });
  return {
    id: alertId(job.rule_id, unit, e.start),
    start: iso(e.start),
    fired: iso(e.fired),
    end: e.end === null ? null : iso(e.end),
    lat: e.lat,
    lon: e.lon,
    max: e.maxSpeed,
    sensors: worst.length > 0 ? worst : null,
  };
}

interface Io {
  db: AlertRecomputesDb;
  ch: ClickHouseClient;
}

async function compute(job: RecomputeJob, io: Io, signal: AbortSignal, onUnit: () => void): Promise<Map<string, RecomputedAlert[]>> {
  if (job.zones.length > MAX_ZONES) throw new Rejected('too_many_zones');
  const limits = job.rule.conditions.filter((c) => c.type === 'sensor').map((c) => c.name.toLowerCase());
  const [from, to] = [job.from_at.getTime(), job.to_at.getTime()];
  const signals = String(usesSignals(job.rule));
  const out = new Map<string, RecomputedAlert[]>();
  let total = 0;
  const queue = [...job.units];
  const worker = async (): Promise<void> => {
    for (let u = queue.shift(); u; u = queue.shift()) {
      const rows = limits.length === 0 ? [] : await io.db.sensors(job, u.id, [...new Set(limits)]);
      const own = limits.map((name) => rows.find((s) => s.name.toLowerCase() === name));
      const points: Point[] = [];
      // Өдрөөр: нэг хариу санах ойд багтана.
      for (let t = from - WARM_UP_MS; t < to; t += DAY_MS) {
        signal.throwIfAborted();
        const span = { from: String(t), to: String(Math.min(t + DAY_MS, to)) };
        const day = await readRulePoints(
          io.ch,
          { tenant: job.tenant_id, unit: u.id, ...span, signals },
          own,
          u.ignition,
          MAX_POINTS - points.length + 1,
          signal,
        );
        for (const p of day) points.push(p);
        if (points.length > MAX_POINTS) throw new Rejected('too_many_points');
      }
      const episodes = await unblocked(evaluateSteps(points, job.rule, job.zones, job.timezone, to), () => {
        signal.throwIfAborted();
      });
      const found = episodes.filter((e) => e.start >= from && e.start < to).map((e) => toAlert(job, u.id, e, own));
      total += found.length;
      if (total > MAX_ALERTS) throw new Rejected('too_many_alerts');
      out.set(u.id, found);
      onUnit();
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  return out;
}

export interface Recomputer {
  readonly counts: Readonly<Record<'done' | 'queued' | 'failed' | 'stale', number>>;
  stop(): Promise<void>;
}

export function startRecomputer(
  io: Io,
  o: { pollMs: number; log: (level: 'info' | 'warn', text: string) => void; describe: (err: unknown) => string },
): Recomputer {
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

  const work = async (job: RecomputeJob): Promise<void> => {
    // Аль нэг машин бүтэлгүйтвэл бусдынх нь уншилт ч зогсоно.
    const ctl = new AbortController();
    const signal = AbortSignal.any([stop.signal, ctl.signal]);
    let units = 0;
    const beat = setInterval(() => {
      io.db.progress(job, units).then(
        (alive) => {
          if (!alive) ctl.abort(new Cancelled());
        },
        // Сан түр унавал түрээс (2 мин) дуустал үргэлжилнэ.
        () => undefined,
      );
    }, HEARTBEAT_MS);
    const timer = setTimeout(() => {
      ctl.abort(new Rejected('timeout'));
    }, TIMEOUT_MS);
    let error: string | null = null;
    let retry = false;
    try {
      const found = await compute(job, io, signal, () => {
        units += 1;
      });
      for (const u of job.units) {
        signal.throwIfAborted();
        const r = await io.db.apply(job, u.id, found.get(u.id) ?? []);
        if (r === 'stale') throw new Cancelled();
        if (r === 'rule_changed') throw new Rejected(r);
      }
    } catch (caught) {
      const err: unknown = signal.aborted ? signal.reason : caught;
      ctl.abort(err);
      if (err instanceof Rejected) error = err.code;
      else if (err instanceof Cancelled) error = 'cancelled';
      else {
        // Сангийн алдаа (холболт, хугацаа) ч түр.
        retry = err instanceof Shutdown || err instanceof ClickHouseUnavailableError || (err as { code?: unknown }).code !== undefined;
        error = retry ? 'unavailable' : 'internal';
        if (!(err instanceof Shutdown)) o.log('warn', `дүрмийн дахин тооцоо ${job.id}: ${o.describe(err)}`);
      }
    } finally {
      clearInterval(beat);
      clearTimeout(timer);
    }
    const result = await io.db.finish(job, error, retry);
    if (result in counts) counts[result as keyof typeof counts] += 1;
    o.log('info', `дүрмийн дахин тооцоо ${job.id}: ${result}`);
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
        o.log('warn', `дүрмийн дахин тооцооны дараалал: ${o.describe(err)}`);
        await sleep(Math.min(o.pollMs * 2 ** failures, 30_000));
      }
    }
  };
  const main = loop();
  return {
    counts,
    async stop() {
      stop.abort(new Shutdown());
      await main;
    },
  };
}
