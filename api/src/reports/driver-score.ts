// «Жолоодлогын үнэлгээ» (M04, ADR-0055): жолооч бүрийн оноо, бүх машин дээрх замаар нь.
import { speedText, type Measures } from '../common/measures';
import type { T } from '../i18n/t';
import type { AssignmentRow } from './driver-tables';
import { daily, MAX_PLAUSIBLE_KMH, type Points, segment, type Segments, silentGap, type StopRule } from './segments';
import { speeding } from './signals';

/** Үүнээс бага замд ганц үйлдэл оноог хэт хөдөлгөнө. */
export const MIN_SCORE_KM = 50;
const SEVERE_KMH = 20;
const SEVERE_WEIGHT = 3;
const HARSH_PER_100KM = 5;
/** GPS-ийн хэлбэлзэл биш, бодит гүйлт. */
const MIN_KM = 0.5;

/** `HARSH_SQL`-ийн битүүд. */
export const HARSH = { accel: 1, brake: 2, corner: 4 } as const;
export interface HarshEvents {
  t: Float64Array;
  kind: Uint8Array;
}
export const NO_HARSH: HarshEvents = { t: new Float64Array(), kind: new Uint8Array() };

/** Хурдны зөрүүгээр: цэгүүд үүнээс сийрэг бол тоормосыг дундажлаад нуучихдаг. */
const DENSE_MS = 3_000;
const DENSE_MIN_MS = 500;
const DENSE_SHARE = 0.8;
const ACCEL = 2.5;
const BRAKE = -3;
/** Үүнээс их бол GPS-ийн үсрэлт. */
const IMPOSSIBLE = 10;
const MIN_CHANGE_KMH = 8;

const time = (p: Points, i: number): number => p.t[i] ?? 0;

/** Нягт илгээдэг машинд огцом хурдлалт, тоормос; сийрэг бол null: «байхгүй» биш, хэмжигдээгүй. */
export function harshFromSpeed(p: Points, s: Segments): HarshEvents | null {
  let dense = 0;
  let all = 0;
  const t: number[] = [];
  const kind: number[] = [];
  for (const trip of s.trips) {
    let last = 0;
    for (let k = trip.i0 + 1; k <= trip.i1; k++) {
      const ms = time(p, k) - time(p, k - 1);
      if (ms <= 0 || silentGap(p, k, s.quietKmh)) {
        last = 0;
        continue;
      }
      all += ms;
      if (ms <= DENSE_MS) dense += ms;
      const change = (p.speed[k] ?? Number.NaN) - (p.speed[k - 1] ?? Number.NaN);
      const a = change / 3.6 / (ms / 1000);
      const sudden = ms >= DENSE_MIN_MS && ms <= DENSE_MS && Math.abs(change) >= MIN_CHANGE_KMH && Math.abs(a) <= IMPOSSIBLE;
      const now = !sudden ? 0 : a >= ACCEL ? HARSH.accel : a <= BRAKE ? HARSH.brake : 0;
      // Хэдэн цэг дамнасан нэг тоормос нэг л үйлдэл.
      if (now !== 0 && now !== last) {
        t.push(time(p, k));
        kind.push(now);
      }
      last = now;
    }
  }
  return all > 0 && dense >= all * DENSE_SHARE ? { t: Float64Array.from(t), kind: Uint8Array.from(kind) } : null;
}

interface Part {
  km: number;
  /** Үүнээс мэдээлэлтэй явсан: холбоогүй үеийн жолоодлогыг мэдэхгүй тул оноо зөвхөн үүгээр. */
  known: number;
  drive: number;
  over: number;
  severe: number;
  max: number | null;
  /** Огцом үйлдлийг хэмжиж байсан зам. */
  measured: number;
  accel: number;
  brake: number;
  corner: number;
}
const empty = (): Part => ({ km: 0, known: 0, drive: 0, over: 0, severe: 0, max: null, measured: 0, accel: 0, brake: 0, corner: 0 });
function merge(a: Part, b: Part): void {
  for (const k of ['km', 'known', 'drive', 'over', 'severe', 'measured', 'accel', 'brake', 'corner'] as const) a[k] += b[k];
  if (b.max !== null) a.max = Math.max(a.max ?? 0, b.max);
}

/**
 * Төхөөрөмжийн мэдэгдлийг хугацааны дундуур асаасан байж болно: эхний үйлдэлтэй аяллаас өмнөх замыг хэмжсэн гэж үзэхгүй.
 * Хэсэг бүрийн түүнээс хойших мэдээлэлтэй зам.
 */
function measuredKm(p: Points, s: Segments, marks: readonly number[], reported: HarshEvents): number[] {
  const first = reported.t[0] ?? 0;
  const trip = s.trips.find((r) => time(p, r.i1) >= first);
  const since = Math.min(first, trip ? time(p, trip.i0) : first);
  const from = marks[0] ?? 0;
  // Эхний хэсэгт түүнээс өмнөх нь орно.
  return daily(p, s, [from, ...marks.map((m) => Math.max(m, since))]).slice(1).map((d) => d.km - d.silentKm);
}

/** `marks`-ийн хэсэг бүрийн дүн. `reported` — төхөөрөмжийн өөрийн мэдэгдсэн үйлдэл; байвал түүнийг л тоолно. */
export function scoreParts(p: Points, s: Segments, marks: readonly number[], limitKmh: number, reported: HarshEvents): Part[] {
  const harsh = reported.t.length > 0 ? reported : harshFromSpeed(p, s);
  const since = reported.t.length > 0 ? measuredKm(p, s, marks, reported) : null;
  const out = daily(p, s, marks).map<Part>((d, i) => {
    const known = d.km - d.silentKm;
    return { ...empty(), km: d.km, known, drive: d.driveMs, max: d.maxSpeed, measured: since ? (since[i] ?? 0) : harsh ? known : 0 };
  });
  /** `at`-ийг агуулсан хэсэг; гадуур бол -1. */
  const find = (at: number): number => {
    let i = out.length - 1;
    while (i >= 0 && (marks[i] ?? 0) > at) i -= 1;
    return at < (marks.at(-1) ?? 0) ? i : -1;
  };
  for (const r of speeding(p, limitKmh)) {
    for (let k = r.i0 + 1; k <= r.i1; k++) {
      const a = time(p, k - 1);
      const b = time(p, k);
      const speeds = [p.speed[k - 1] ?? 0, p.speed[k] ?? 0].filter((v) => v <= MAX_PLAUSIBLE_KMH);
      const severe = speeds.length > 0 && speeds.reduce((x, y) => x + y, 0) / speeds.length > limitKmh + SEVERE_KMH;
      for (let i = Math.max(0, find(a)); i < out.length && (marks[i] ?? 0) < b; i++) {
        const part = out[i];
        const ms = Math.min(b, marks[i + 1] ?? b) - Math.max(a, marks[i] ?? a);
        if (!part || ms <= 0) continue;
        part.over += ms;
        if (severe) part.severe += ms;
      }
    }
  }
  if (harsh) {
    let trip = 0;
    for (let i = 0; i < harsh.t.length; i++) {
      const at = harsh.t[i] ?? 0;
      while (trip < s.trips.length && time(p, s.trips[trip]?.i1 ?? 0) < at) trip += 1;
      const run = s.trips[trip];
      // Зогсоолд түлхсэн, ачаа буулгасан доргилт жолоодлого биш.
      if (!run || at < time(p, run.i0)) continue;
      const part = out[find(at)];
      const kind = harsh.kind[i] ?? 0;
      if (!part) continue;
      for (const k of ['accel', 'brake', 'corner'] as const) if (kind & HARSH[k]) part[k] += 1;
    }
  }
  return out;
}

export interface Score {
  score: number | null;
  speedLoss: number;
  /** null: хэмжигдээгүй. */
  harshLoss: number | null;
}
export function score(x: Part): Score {
  const speedLoss = x.drive > 0 ? Math.round((100 * (x.over + (SEVERE_WEIGHT - 1) * x.severe)) / x.drive) : 0;
  const harshLoss = x.measured >= MIN_SCORE_KM ? Math.round((HARSH_PER_100KM * 100 * (x.accel + x.brake + x.corner)) / x.measured) : null;
  return { score: x.known < MIN_SCORE_KM ? null : Math.max(0, 100 - speedLoss - (harshLoss ?? 0)), speedLoss, harshLoss };
}

type Cell = string | number | null;
interface Entry {
  driver: string | null;
  units: string[];
  sum: Part;
}

/** Машин бүрийг дарааллаар нэмж, эцэст нь жолоочоор нэгтгэнэ: нэг жолооч хэд хэдэн машинд явдаг. */
export class DriverScores {
  readonly #by = new Map<string, Entry>();
  constructor(
    private readonly limitKmh: number,
    private readonly from: number,
    private readonly to: number,
  ) {}

  add(unit: { id: string; name: string }, p: Points, rule: StopRule, list: readonly AssignmentRow[], reported: HarshEvents): void {
    if (p.length === 0) return;
    const clip = (at: number): number => Math.min(this.to, Math.max(this.from, at));
    const marks = [...new Set([this.from, ...list.flatMap((a) => [clip(a.start), clip(a.end ?? this.to)]), this.to])].sort((a, b) => a - b);
    scoreParts(p, segment(p, rule), marks, this.limitKmh, reported).forEach((part, i) => {
      if (part.km <= 0) return;
      const at = marks[i] ?? 0;
      const who = list.find((a) => at >= clip(a.start) && at < clip(a.end ?? this.to));
      // Жолооч оноодоггүй байгууллагад машин бүрээр.
      const key = who ? `d${who.driver_id}` : `u${unit.id}`;
      const e = this.#by.get(key) ?? { driver: who?.driver ?? null, units: [], sum: empty() };
      if (e.units.at(-1) !== unit.name) e.units.push(unit.name);
      merge(e.sum, part);
      this.#by.set(key, e);
    });
  }

  /** Жолоочид эхэлж, дотор нь өндөр оноотой нь дээр; оноогүй нь доор. */
  rows(t: T): Cell[][] {
    return [...this.#by.values()]
      .filter((e) => e.sum.km >= MIN_KM)
      .map((e) => ({ ...e, ...score(e.sum) }))
      .sort((a, b) => Number(a.driver === null) - Number(b.driver === null) || (b.score ?? -1) - (a.score ?? -1) || b.sum.km - a.sum.km)
      .map(({ driver, units, sum: x, score: points, speedLoss, harshLoss }) => {
        const counted = x.measured > 0;
        const note = [
          driver === null ? t('Жолооч оноогоогүй үед явсан') : null,
          points === null ? t('Оноо тавихад мэдээлэлтэй зам хүрэлцэхгүй') : null,
          counted ? (x.measured < x.known * DENSE_SHARE ? t('Огцом үйлдлийг замын зарим хэсэгт л хэмжсэн') : null) : t('Огцом үйлдэл хэмжигдээгүй'),
        ];
        return [
          driver, units.join(', '), points, Math.round(x.km * 100) / 100, x.drive, x.over, x.max === null ? null : Math.round(x.max * 10) / 10,
          speedLoss, ...(counted ? [x.accel, x.brake, x.corner, harshLoss] : [null, null, null, null]),
          note.filter((n) => n !== null).join('. ') || null,
        ];
      });
  }
}

export const scoreText = (limitKmh: number, m: Measures, t: T): string =>
  [
    t('100 оноогоос хасна. {0}-ээс хэтэрсэн хугацаа явсан хугацааны 1% бүрд 1 оноо, {1}-ээс дээш бол 3 оноо.', speedText(limitKmh, m, t), speedText(limitKmh + SEVERE_KMH, m, t)),
    t('Огцом хурдлах, тоормослох, эргэх нь 100 км-т ногдох үйлдэл бүрд 5 оноо.'),
    t('Огцом үйлдлийг төхөөрөмж өөрөө мэдэгддэг эсвэл байршлаа 3 секунд тутам илгээдэг машинд л тооцно. Бусдад нь зөвхөн хурдаар үнэлсэн тул оноог нь хооронд нь шууд харьцуулж болохгүй.'),
    t('Холбоогүй явсан замыг үнэлэхгүй: мэдээлэлтэй зам {0} км-ээс бага бол оноо тавихгүй. Жолоочийн зөвхөн энэ тайланд орсон машинаар явсан зам орно.', MIN_SCORE_KM),
  ].join(' ');
