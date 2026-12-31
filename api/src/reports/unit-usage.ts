// Машин бүрийн өдрийн гүйлт, мото цаг (ADR-0053): засварын тооцоонд. Тайлантай ижил тодорхойлолтоор (`segment`, `daily`, `engineSpans`).
import type { ReportIo } from './run-report';
import { daily, type Points, segment, type StopRule } from './segments';
import { engineSpans, ignitionFault } from './signals';
import { addDays, dayCount, dayStarts, Zone } from './zone';

const IDLE_MS = 30_000;
/** Уншигдахгүй байгаа машин бусдыг хүлээлгэхгүй. */
const RETRY_MS = 30 * 60_000;
/** Хуучин түүхийг нөхөх нь тайлангийн уншилтыг шахахгүй. */
const PAUSE_MS = 50;
/** Асаалттай цагт ногдох дундаж хурд үүнээс их бол асаалтын мэдээлэл дутуу. Богино зайд GPS-ийн савлагаа хэмжилтийг гажуудуулна. */
const MAX_AVG_KMH = 150;
const MIN_KM = 1;

export interface UsageJob {
  tenant_id: string;
  unit_id: string;
  timezone: string;
  ignition: boolean;
  stop_min: number;
  stop_speed: number;
  from_day: string;
  to_day: string;
}
export interface UnitDay {
  day: string;
  km: number;
  /** null: асаалтын мэдрэгч нь ашиглагдахгүй. */
  engine_ms: number | null;
}
export interface UnitUsageDb {
  unitUsageDue(skip: readonly string[]): Promise<UsageJob | null>;
  saveUnitUsage(j: UsageJob, days: readonly UnitDay[]): Promise<void>;
}

/** `days`: өдрүүдийн эхлэл ба сүүлийн өдрийн төгсгөл (n + 1 утга). */
export function usagePerDay(p: Points, rule: StopRule, ignition: boolean, days: readonly number[]): { km: number; engineMs: number | null }[] {
  const s = segment(p, rule);
  const km = daily(p, s, days).map((d) => d.km);
  if (p.length > 0 && ignitionFault(p, ignition)) return km.map((x) => ({ km: x, engineMs: null }));
  const engine = km.map(() => 0);
  let d = 0;
  for (const span of engineSpans(p, s)) {
    while (d + 1 < engine.length && (days[d + 1] ?? 0) <= span.from) d += 1;
    for (let i = d; i < engine.length && (days[i] ?? 0) < span.to; i++) {
      engine[i] = (engine[i] ?? 0) + Math.min(span.to, days[i + 1] ?? 0) - Math.max(span.from, days[i] ?? 0);
    }
  }
  // Мэдрэгч зарим өдөр л ажилласан байж болно: асаагүй машин явахгүй тул ийм өдрийн «0 цаг» худал.
  return km.map((x, i) => {
    const ms = engine[i] ?? 0;
    return { km: x, engineMs: x >= MIN_KM && x > (MAX_AVG_KMH * ms) / 3_600_000 ? null : ms };
  });
}

export async function computeUsage(j: UsageJob, points: ReportIo['points'], signal: AbortSignal): Promise<UnitDay[]> {
  // Хоёр талдаа нэг өдөр илүү уншина: шөнө дамнасан хэсэг тасрахгүй.
  const first = addDays(j.from_day, -1);
  const days = dayStarts(new Zone(j.timezone), first, addDays(j.to_day, 1));
  const p = await points(j.tenant_id, j.unit_id, days[0] ?? 0, Math.min(days.at(-1) ?? 0, Date.now()), signal);
  return usagePerDay(p, { minMinutes: j.stop_min, speedKmh: j.stop_speed }, j.ignition, days)
    .slice(1, 1 + dayCount(j.from_day, j.to_day))
    .map((x, i) => ({ day: addDays(j.from_day, i), km: Math.round(x.km * 1000) / 1000, engine_ms: x.engineMs === null ? null : Math.round(x.engineMs) }));
}

export function startUnitUsage(
  db: UnitUsageDb,
  points: ReportIo['points'],
  o: { log: (level: 'info' | 'warn', text: string) => void; describe: (err: unknown) => string },
): { stop(): Promise<void> } {
  const ctl = new AbortController();
  // Функцээр: await-ийн дараа ч шинэ утгыг уншина.
  const stopped = (): boolean => ctl.signal.aborted;
  const failed = new Map<string, number>();
  let wake: (() => void) | undefined;
  const sleep = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const t = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });
  const loop = async (): Promise<void> => {
    while (!stopped()) {
      let wait = IDLE_MS;
      let unit: string | undefined;
      try {
        for (const [id, at] of failed) if (Date.now() - at > RETRY_MS) failed.delete(id);
        const job = await db.unitUsageDue([...failed.keys()]);
        if (job) {
          unit = job.unit_id;
          await db.saveUnitUsage(job, await computeUsage(job, points, ctl.signal));
          wait = PAUSE_MS;
        }
      } catch (err) {
        if (stopped()) return;
        if (unit) failed.set(unit, Date.now());
        o.log('warn', `машины хэрэглээ${unit ? ` ${unit}` : ''}: ${o.describe(err)}`);
        wait = unit ? 1_000 : IDLE_MS;
      }
      if (!stopped()) await sleep(wait);
    }
  };
  const running = loop();
  return {
    async stop() {
      ctl.abort();
      wake?.();
      await running;
    },
  };
}
