// Босго зөвлөгч (M02): дүрмийн хязгаарын ойролцоох утгууд. Туршилт утга бүрд хэдэн анхааруулга гарах байсныг тооцно.
import type { RuleSpec } from './evaluate';

export interface ThresholdAxis {
  kind: 'speed' | 'sensor' | 'duration';
  /** Хязгаар нь аль нөхцөлийнх. null: `min_duration_s`. */
  condition: number | null;
  current: number;
  /** Одоогийн утга ба хоёр талын утгууд, өсөхөөр. */
  values: number[];
}

const EACH_SIDE = 2;
const MAX_SPEED = 250;
const MIN_SPEED = 10;
const DURATIONS_S = [0, 60, 180, 300, 600, 1200, 1800, 3600, 7200, 14_400];
/** Үргэлжлэх хугацаа нь утгагүй нөхцөл: яаралтай, эсвэл өөрийн хугацаатай. */
const NO_DURATION = ['sos', 'power_cut', 'offline'];

/** `current`-ийн хоёр талаас хамгийн ойрын утгууд. */
function around(current: number, candidates: readonly number[]): number[] {
  const sorted = [...new Set(candidates)].sort((a, b) => a - b);
  return [...sorted.filter((v) => v < current).slice(-EACH_SIDE), current, ...sorted.filter((v) => v > current).slice(0, EACH_SIDE)];
}

/** Утгын ойролцоогоор 10%: 1, 2, 5 × 10ⁿ. */
function step(value: number): number {
  if (value === 0) return 1;
  const raw = Math.abs(value) / 10;
  const power = 10 ** Math.floor(Math.log10(raw));
  const lead = raw / power;
  return (lead < 1.5 ? 1 : lead < 3.5 ? 2 : lead < 7.5 ? 5 : 10) * power;
}

/** `digital`: тийм/үгүй мэдрэгчийн нэрс (жижиг үсгээр), хязгаар нь өөрчлөгдөхгүй. */
export function thresholdAxis(rule: RuleSpec, digital: ReadonlySet<string>): ThresholdAxis | null {
  const speedAt = rule.conditions.findIndex((c) => c.type === 'speed');
  const speed = rule.conditions[speedAt];
  if (speed?.type === 'speed') {
    const tens = Array.from({ length: (MAX_SPEED - MIN_SPEED) / 10 + 1 }, (_, i) => MIN_SPEED + i * 10);
    return { kind: 'speed', condition: speedAt, current: speed.over_kmh, values: around(speed.over_kmh, tens) };
  }
  const sensorAt = rule.conditions.findIndex((c) => c.type === 'sensor' && !digital.has(c.name.toLowerCase()));
  const sensor = rule.conditions[sensorAt];
  if (sensor?.type === 'sensor') {
    const by = step(sensor.value);
    const near = [-2, -1, 1, 2].map((k) => Number((sensor.value + k * by).toPrecision(10)));
    return { kind: 'sensor', condition: sensorAt, current: sensor.value, values: around(sensor.value, near) };
  }
  if (rule.conditions.some((c) => NO_DURATION.includes(c.type))) return null;
  return { kind: 'duration', condition: null, current: rule.min_duration_s, values: around(rule.min_duration_s, DURATIONS_S) };
}

export function withThreshold<R extends RuleSpec>(rule: R, axis: ThresholdAxis, value: number): R {
  if (axis.condition === null) return { ...rule, min_duration_s: value };
  return {
    ...rule,
    conditions: rule.conditions.map((c, i) => {
      if (i !== axis.condition) return c;
      if (c.type === 'speed') return { ...c, over_kmh: value };
      return c.type === 'sensor' ? { ...c, value } : c;
    }),
  };
}
