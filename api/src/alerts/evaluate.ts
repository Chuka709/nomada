// Дүрмийг цагийн дарааллаарх цэгүүд дээр шалгана (ADR-0019 §3–5). Stream-ийн шалгагч ижил дүрмээр ажиллана: хоёуланг
// schemas/alert-rules/cases.json-ийн жишээгээр шалгаж, зөрүүг барина. Дүрмийг өөрчилбөл жишээг хамт өөрчилнө.
import type { GeofenceShape } from './zones';
import { zoneDistanceM, zoneIndex } from './zones';

export type Condition =
  | { type: 'speed'; over_kmh: number }
  | { type: 'geofence'; state: 'inside' | 'outside' }
  | { type: 'stopped' }
  | { type: 'ignition'; on: boolean }
  | { type: 'moving' }
  | { type: 'towing' }
  | { type: 'power_cut' }
  | { type: 'sos' }
  | { type: 'gps_lost' }
  | SensorCondition
  | OfflineCondition;
/** Мэдрэгчийн утга хязгаараас их, бага. Мэдрэгчийг машин бүрд нэрээр нь олно (том, жижиг үсэг ялгахгүй). */
export interface SensorCondition {
  type: 'sensor';
  name: string;
  op: 'above' | 'below';
  value: number;
}
/** Мэдээлэл ирэхгүй болсон. Дүрэмд ганцаараа байна. */
export interface OfflineCondition {
  type: 'offline';
  /** Явж байхад мэдээлэл тасарснаас хойш. */
  moving_min: number;
  /** Зогсож байхад. */
  stopped_min: number;
}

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
  /** Гадаад тэжээлийн хүчдэл, В. */
  pwr?: number | null;
  /** Төхөөрөмжийн дохио, таслалаар (`sos`, `powerCut`…). */
  alarm?: string | null;
  /** false — хүчинтэй байршилгүй: `lat`, `lon`, `spd`-г тооцохгүй, зөвхөн дохио. */
  fix?: boolean;
  /** GPS дохиогүйгээс байршилгүй (`fix: false`); heartbeat зэрэг байршил агуулаагүй мессеж биш. */
  lost?: boolean;
  /** Мэдрэгчийн нөхцөл бүрийн хэмжилт, дарааллаараа. undefined — параметр нь ирээгүй, null — утгагүй. */
  sensors?: readonly (number | null | undefined)[];
}

export interface Episode {
  /** Нөхцөл биелж эхэлсэн цаг. */
  start: number;
  /** Мэдэгдэх цаг: хамгийн бага хугацаа, завсарлага дууссаны дараа. */
  fired: number;
  /** null — цонхны төгсгөлд үргэлжилж байсан. */
  end: number | null;
  /** null — байршил хараахан мэдэгдээгүй. */
  lat: number | null;
  lon: number | null;
  maxSpeed: number | null;
  /** Мэдрэгчийн нөхцөл бүрд хязгаараас хамгийн их хазайсан утга, дарааллаараа. null — хязгаар даваагүй. */
  worst: readonly (number | null)[];
}

const SPEED_HYSTERESIS_KMH = 5;
const STOP_BELOW_KMH = 3;
const MOVE_FROM_KMH = 8;
const STOP_RADIUS_M = 100;
export const ZONE_BUFFER_M = 50;
/** Ийм завсарт хурд ямар байсныг мэдэхгүй: хурдны нөхцөл тасарсанд тооцогдоно. */
const GAP_MS = 5 * 60_000;

/** Хөдөлгөөн: ийм удаан зогсвол дууссан (гэрлэн дохио, түгжрэл биш). */
const MOVE_ENDS_MS = 5 * 60_000;
/** Ийм завсарт машин хөдөлсөн эсэхийг мэдэхгүй. */
const MOVE_GAP_MS = 30 * 60_000;
/** Чирэх: асаалтгүйгээр ийм зай шилжвэл; ийм удаан зогсвол дууссан. */
const TOW_M = 200;
const TOW_ENDS_MS = 10 * 60_000;
/** Тэжээл: үүнээс доош бол салгасан (12/24 В-ийн суларсан зайнаас ялгана). */
const POWER_MIN_V = 5;
/** Хүчдэл хэмждэггүй төхөөрөмж тасарсан хэвээр байхад дохиогоо давтдаг; ийм удаан ирэхгүй бол дууссан. */
const CUT_HOLD_MS = 10 * 60_000;
/** Товчийг нэг дарахад дохио хэд хэд ирдэг: нэг анхааруулга. */
const SOS_HOLD_MS = 5 * 60_000;
/** Мэдрэгчийн утга дараагийн хэмжилт хүртэл, гэхдээ ийм хугацаанаас ихгүй хүчинтэй. */
const SENSOR_HOLD_MS = 2 * 3_600_000;
// Traccar-ийн нэр (`alarm`) ба GPS103-ийн түүхий команд (`command`, Wialon-оос дамжихад).
const SOS_ALARMS = new Set(['sos', 'help me']);
const CUT_ALARMS = new Set(['powercut', 'removing', 'ac alarm']);
const RESTORED_ALARM = 'powerrestored';
export const usesSignals = (rule: RuleSpec): boolean =>
  rule.conditions.some((c) => ['sos', 'power_cut', 'gps_lost', 'offline', 'sensor'].includes(c.type));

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
  /** Түүхийн төгсгөл: сүүлийн цэгээс хойших чимээгүй хугацааг тооцоход. */
  until?: number,
): Generator<undefined, Episode[]> {
  const offline = rule.conditions.find((c) => c.type === 'offline');
  if (offline) return silences(points, rule, offline, until);
  const inSchedule = scheduleCheck(rule.schedule, timeZone);
  const uses = (type: Condition['type']): boolean => rule.conditions.some((c) => c.type === type);
  const [useSpeed, useStop, useZone] = [uses('speed'), uses('stopped'), uses('geofence')];
  const [useMove, useTow, useSignals] = [uses('moving'), uses('towing'), usesSignals(rule)];
  // Орох/гарах, асах/унтрах нь шилжилт: эхний цэгээс хойш өөрчлөлт хараагүй бол үйл явдал болоогүй.
  let armed = rule.conditions.some((c) => c.type !== 'geofence' && c.type !== 'ignition');

  const limits = rule.conditions.filter((c) => c.type === 'sensor');
  const measured: ({ t: number; value: number | null } | undefined)[] = limits.map(() => undefined);

  const out: Episode[] = [];
  let open: Episode | null = null;
  let since: { t: number; lat: number | null; lon: number | null } | null = null;
  let max: number | null = null;
  let worst: (number | null)[] = limits.map(() => null);
  let cooldownUntil = -Infinity;

  let speed: number | null = null;
  let ignition: boolean | null = null;
  let stop: Point | null = null;
  let inZone = false;
  let prev: Point | null = null;
  let moving = false;
  // Асаалт огт асаж байгаагүй бол утас нь холбогдоогүй: «унтраалттай» гэдэг нь бодит биш.
  let ignitionWorks = false;
  let park: Point | null = null;
  let tow = false;
  // Хүчдэл нь үргэлж 0 ирдэг төхөөрөмж бий: хэвийн утга нэг удаа ирсний дараа л тасарсныг мэднэ.
  let powerWorks = false;
  let powerLow = false;
  let cutAt = -Infinity;
  let sosAt = -Infinity;
  let noFix = false;

  const close = (t: number): void => {
    if (open) {
      open.end = t;
      cooldownUntil = t + rule.cooldown_s * 1000;
      open = null;
    }
    since = null;
    max = null;
    worst = limits.map(() => null);
  };

  const apply = (p: Point, at: { lat: number; lon: number } | null): void => {
    const beyond = (c: SensorCondition): number | null => {
      const m = measured[limits.indexOf(c)];
      if (!m || m.value === null || p.t - m.t > SENSOR_HOLD_MS) return null;
      return (c.op === 'above' ? m.value > c.value : m.value < c.value) ? m.value : null;
    };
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
        case 'moving':
          return moving;
        case 'towing':
          return tow;
        case 'power_cut':
          return (powerWorks && powerLow) || p.t - cutAt < CUT_HOLD_MS;
        case 'sos':
          return p.t - sosAt < SOS_HOLD_MS;
        case 'gps_lost':
          return noFix;
        case 'sensor':
          return beyond(c) !== null;
        case 'offline':
          return false;
      }
    };
    const met = rule.match === 'all' ? rule.conditions.every(test) : rule.conditions.some(test);
    if (!met || !inSchedule(p.t)) {
      if (!met) armed = true;
      close(p.t);
      return;
    }
    if (!armed) return;
    since ??= { t: p.t, lat: at?.lat ?? null, lon: at?.lon ?? null };
    if (p.fix !== false && p.spd !== null) max = Math.max(max ?? 0, p.spd);
    limits.forEach((c, i) => {
      const v = beyond(c);
      const old = worst[i] ?? null;
      if (v !== null && (old === null || (c.op === 'above' ? v > old : v < old))) worst[i] = v;
    });
    const due: number = Math.max(since.t + rule.min_duration_s * 1000, cooldownUntil);
    if (!open && p.t >= due) {
      open = { start: since.t, fired: due, end: null, lat: since.lat, lon: since.lon, maxSpeed: max, worst };
      out.push(open);
    }
    if (open) open.maxSpeed = max;
  };

  const near = zoneIndex(zones, ZONE_BUFFER_M);
  let n = 0;
  let seen: number | null = null;
  for (const raw of points) {
    if (++n % STEP === 0) yield;
    // Дохио нь ихэвчлэн сүүлийн байршилтайгаа ижил секундтэй: зөвхөн дохиог нь авна.
    const again = prev !== null && raw.t <= prev.t;
    if (useSignals) {
      const alarms = (raw.alarm ?? '').split(',').map((a) => a.trim().toLowerCase());
      if (alarms.some((a) => SOS_ALARMS.has(a))) sosAt = raw.t;
      const pwr = raw.pwr ?? null;
      if (alarms.includes(RESTORED_ALARM) || (!again && pwr !== null && pwr >= POWER_MIN_V)) cutAt = -Infinity;
      if (alarms.some((a) => CUT_ALARMS.has(a))) cutAt = raw.t;
      if (pwr !== null && !again) {
        powerLow = pwr < POWER_MIN_V;
        powerWorks ||= !powerLow;
      }
    }
    if (limits.length > 0) {
      if (seen !== null && raw.t - seen > SENSOR_HOLD_MS) {
        close(seen);
        measured.fill(undefined);
      }
      limits.forEach((_, i) => {
        const value = raw.sensors?.[i];
        const old = measured[i];
        if (value !== undefined && (!old || raw.t > old.t)) measured[i] = { t: raw.t, value };
      });
      seen = raw.t;
    }
    if (raw.fix === false && !again) {
      if (raw.ign !== null) ignition = raw.ign;
      ignitionWorks ||= ignition === true;
      noFix ||= raw.lost === true;
    }
    if (raw.fix === false || again) {
      if (useSignals) apply(raw, prev);
      continue;
    }
    // Хурд Float32-оор хадгалагддаг: яг 80 км/ц нь 80.00003 болж ирдэг тул 0.1 хүртэл тоймлоно.
    const p = raw.spd === null ? raw : { ...raw, spd: Math.round(raw.spd * 10) / 10 };
    if (useSpeed && prev && p.t - prev.t > GAP_MS) {
      close(prev.t);
      speed = null;
    }
    noFix = false;
    if (p.spd !== null) speed = p.spd;
    if (p.ign !== null) ignition = p.ign;
    ignitionWorks ||= ignition === true;
    const longGap = prev !== null && p.t - prev.t > MOVE_GAP_MS;
    if (useMove && prev && longGap) {
      close(prev.t);
      moving = false;
    }
    if (useStop || useMove || useTow) {
      const moved = stop !== null && ((p.spd ?? 0) >= MOVE_FROM_KMH || distanceM(stop, p) > STOP_RADIUS_M);
      if (moved) {
        stop = null;
        // «Аль нэг» нөхцөлтэй дүрэмд бусад нөхцөл нь үргэлжилж болно; «бүгд» бол энэ зогсолт дууссан.
        if (useStop && (rule.match === 'all' || rule.conditions.length === 1)) close(p.t);
      }
      if (stop === null && p.spd !== null && p.spd < STOP_BELOW_KMH) stop = p;
    }
    const still = stop === null ? 0 : p.t - stop.t;
    if (p.spd !== null && p.spd >= MOVE_FROM_KMH) moving = true;
    else if (still >= MOVE_ENDS_MS) moving = false;
    if (ignition !== false || !ignitionWorks) {
      park = null;
      tow = false;
    } else if (park === null || (tow && still >= TOW_ENDS_MS)) {
      park = p;
      tow = false;
    } else if (!tow && distanceM(park, p) > TOW_M) {
      // Мэдээлэлгүй байхад шилжсэн бол өөрөө явсан байж болно: шинэ байрлалаас эхэлнэ.
      if (longGap) park = p;
      else tow = true;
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

    prev = p;
    apply(p, p);
  }
  return out;
}

/** Бичлэг хоорондын чимээгүй хугацаа. Дамжуулалтын явцад stream үүнийг таймераар мэднэ. */
function silences(points: readonly Point[], rule: RuleSpec, c: OfflineCondition, until?: number): Episode[] {
  const out: Episode[] = [];
  let cooldownUntil = -Infinity;
  let speed: number | null = null;
  let at: Point | null = null;
  points.forEach((p, i) => {
    if (p.fix !== false) {
      at = p;
      if (p.spd !== null) speed = p.spd;
    }
    const next = points[i + 1]?.t ?? null;
    const end = next ?? until ?? p.t;
    const limit = (speed !== null && speed >= MOVE_FROM_KMH ? c.moving_min : c.stopped_min) * 60_000;
    const fired = Math.max(p.t + limit, cooldownUntil);
    if (end < fired) return;
    out.push({ start: p.t, fired, end: next, lat: at?.lat ?? null, lon: at?.lon ?? null, maxSpeed: null, worst: [] });
    if (next !== null) cooldownUntil = next + rule.cooldown_s * 1000;
  });
  return out;
}
