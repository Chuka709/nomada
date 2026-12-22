// Дүрмийг цагийн дарааллаарх цэгүүд дээр шалгана (ADR-0019 §3–5). Stream-ийн шалгагч ижил дүрмээр ажиллана: хоёуланг
// schemas/alert-rules/cases.json-ийн жишээгээр шалгаж, зөрүүг барина. Дүрмийг өөрчилбөл жишээг хамт өөрчилнө.
import type { GeofenceShape } from './zones';
import { zoneDistanceM, zoneIndex } from './zones';

export type Condition =
  | { type: 'speed'; over_kmh: number }
  | { type: 'geofence'; state: 'inside' | 'outside' }
  | { type: 'stopped' }
  | { type: 'ignition'; on: boolean };

export interface ScheduleWindow {
  /** ISO: 1 — Даваа … 7 — Ням. Шөнө дамжсан цонх эхэлсэн өдрөөрөө тооцогдоно. */
  days: number[];
  /** HH:MM; `from === to` — бүтэн өдөр. */
  from: string;
  to: string;
}

export interface RuleSpec {
  match: 'all' | 'any';
  conditions: Condition[];
  schedule: ScheduleWindow[] | null;
  min_duration_s: number;
  cooldown_s: number;
}

export interface Point {
  /** Unix мс, өсөхөөр. */
  t: number;
  lat: number;
  lon: number;
  spd: number | null;
  /** null — мэдээлэлгүй эсвэл мэдрэгчгүй машин. */
  ign: boolean | null;
}

export interface Episode {
  /** Нөхцөл биелж эхэлсэн цаг. */
  start: number;
  /** Мэдэгдэх цаг: хамгийн бага хугацаа, завсарлага дууссаны дараа. */
  fired: number;
  /** null — цонхны төгсгөлд үргэлжилж байсан. */
  end: number | null;
  lat: number;
  lon: number;
  maxSpeed: number | null;
}

const SPEED_HYSTERESIS_KMH = 5;
const STOP_BELOW_KMH = 3;
const MOVE_FROM_KMH = 8;
const STOP_RADIUS_M = 100;
export const ZONE_BUFFER_M = 50;
/** Ийм завсарт хурд ямар байсныг мэдэхгүй: хурдны нөхцөл тасарсанд тооцогдоно. */
const GAP_MS = 5 * 60_000;

const RAD = Math.PI / 180;
function distanceM(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const x = (b.lon - a.lon) * RAD * Math.cos(((a.lat + b.lat) / 2) * RAD);
  const y = (b.lat - a.lat) * RAD;
  return Math.hypot(x, y) * 6_371_000;
}

const minutes = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Орон нутгийн цагаар хуваарьт багтах эсэх. Цагийн бүсийн зөрүүг 15 минут тутамд нэг удаа тооцно. */
export function scheduleCheck(schedule: ScheduleWindow[] | null, timeZone: string): (t: number) => boolean {
  if (schedule === null) return () => true;
  const windows = schedule.map((w) => ({ days: new Set(w.days), from: minutes(w.from), to: minutes(w.to) }));
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  });
  const QUARTER = 15 * 60_000;
  let bucket = NaN;
  let offset = 0;
  return (t) => {
    const b = Math.floor(t / QUARTER);
    if (b !== bucket) {
      const p = Object.fromEntries(fmt.formatToParts(b * QUARTER).map((x) => [x.type, Number(x.value)]));
      offset = Date.UTC(p.year ?? 0, (p.month ?? 1) - 1, p.day, p.hour, p.minute) - b * QUARTER;
      bucket = b;
    }
    const local = new Date(t + offset);
    const day = local.getUTCDay() || 7;
    const now = local.getUTCHours() * 60 + local.getUTCMinutes();
    const yesterday = day === 1 ? 7 : day - 1;
    return windows.some((w) =>
      w.from < w.to
        ? w.days.has(day) && now >= w.from && now < w.to
        : (w.days.has(day) && now >= w.from) || (w.days.has(yesterday) && now < w.to),
    );
  };
}

/** Нэг машины төлөв. `zones` — геозоны нөхцөлд хамаарах бүх геозон (аль нэгэнд нь байвал «дотор»). */
export function evaluate(...args: Parameters<typeof evaluateSteps>): Episode[] {
  const steps = evaluateSteps(...args);
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

/** Мөн адил, гэхдээ `STEP` цэг тутам завсарлана: дуудагч нь завсарт бусад хүсэлтэд хариулах боломж өгнө. */
const STEP = 256;
export function* evaluateSteps(
  points: readonly Point[],
  rule: RuleSpec,
  zones: readonly GeofenceShape[],
  timeZone: string,
): Generator<undefined, Episode[]> {
  const inSchedule = scheduleCheck(rule.schedule, timeZone);
  const uses = (type: Condition['type']): boolean => rule.conditions.some((c) => c.type === type);
  const [useSpeed, useStop, useZone] = [uses('speed'), uses('stopped'), uses('geofence')];
  // Орох/гарах, асах/унтрах нь шилжилт: эхний цэгээс хойш өөрчлөлт хараагүй бол үйл явдал болоогүй.
  let armed = rule.conditions.some((c) => c.type === 'speed' || c.type === 'stopped');

  const out: Episode[] = [];
  let open: Episode | null = null;
  let since: Point | null = null;
  let max: number | null = null;
  let cooldownUntil = -Infinity;

  let speed: number | null = null;
  let ignition: boolean | null = null;
  let stop: Point | null = null;
  let inZone = false;
  let prev: Point | null = null;

  const close = (t: number): void => {
    if (open) {
      open.end = t;
      cooldownUntil = t + rule.cooldown_s * 1000;
      open = null;
    }
    since = null;
    max = null;
  };

  const near = zoneIndex(zones, ZONE_BUFFER_M);
  let n = 0;
  for (const raw of points) {
    if (++n % STEP === 0) yield;
    // Хурд Float32-оор хадгалагддаг: яг 80 км/ц нь 80.00003 болж ирдэг тул 0.1 хүртэл тоймлоно.
    const p = raw.spd === null ? raw : { ...raw, spd: Math.round(raw.spd * 10) / 10 };
    if (useSpeed && prev && p.t - prev.t > GAP_MS) {
      close(prev.t);
      speed = null;
    }
    if (p.spd !== null) speed = p.spd;
    if (p.ign !== null) ignition = p.ign;
    if (useStop) {
      const moved = stop !== null && ((p.spd ?? 0) >= MOVE_FROM_KMH || distanceM(stop, p) > STOP_RADIUS_M);
      if (moved) {
        stop = null;
        // «Аль нэг» нөхцөлтэй дүрэмд бусад нөхцөл нь үргэлжилж болно; «бүгд» бол энэ зогсолт дууссан.
        if (rule.match === 'all' || rule.conditions.length === 1) close(p.t);
      }
      if (stop === null && p.spd !== null && p.spd < STOP_BELOW_KMH) stop = p;
    }
    if (useZone) {
      let d = Infinity;
      for (const z of near(p)) {
        d = Math.min(d, zoneDistanceM(z, p, ZONE_BUFFER_M));
        if (d <= 0) break;
      }
      if (d <= 0) inZone = true;
      else if (d > ZONE_BUFFER_M) inZone = false;
    }

    const test = (c: Condition): boolean => {
      switch (c.type) {
        case 'speed':
          return speed !== null && speed > c.over_kmh - (open ? SPEED_HYSTERESIS_KMH : 0);
        case 'geofence':
          return inZone === (c.state === 'inside');
        case 'stopped':
          return stop !== null;
        case 'ignition':
          return ignition === c.on;
      }
    };
    const met = rule.match === 'all' ? rule.conditions.every(test) : rule.conditions.some(test);
    prev = p;
    if (!met || !inSchedule(p.t)) {
      if (!met) armed = true;
      close(p.t);
      continue;
    }
    if (!armed) continue;
    since ??= p;
    if (p.spd !== null) max = Math.max(max ?? 0, p.spd);
    const due: number = Math.max(since.t + rule.min_duration_s * 1000, cooldownUntil);
    if (!open && p.t >= due) {
      open = { start: since.t, fired: due, end: null, lat: since.lat, lon: since.lon, maxSpeed: max };
      out.push(open);
    }
    if (open) open.maxSpeed = max;
  }
  return out;
}
