// Мэдрэгчийн хүснэгт, график (M05, ADR-0025, 3-р PR). ClickHouse түүхий утгыг өдөр, тохируулгын үе, хүснэгтийн хэсэг бүрээр
// нэгтгэнэ; тохируулга энд `calibrate`-аар. Хэсэг дотор шулуун тул дундаж утгын y нь y-үүдийн дундажтай яг тэнцүү.
import { z } from 'zod';
import { localUnit, type Measures } from '../common/measures';
import { MN, type T } from '../i18n/t';
import { calibrate, type Calibration, SENSOR_KINDS, type SensorKind, type Source, tidy } from '../sensors/sensor';
import type { SensorChart } from './result';
import type { Cell, Row } from './tables';

export interface ReportSensor {
  name: string;
  kind: SensorKind;
  unit: string;
  sources: Source[];
  only_ignition_on: boolean;
  calibrations: Calibration[];
}
/** `app.report_sensors`-ын мөр. */
export const SensorRow: z.ZodType<ReportSensor> = z.object({
  name: z.string(),
  kind: z.enum(SENSOR_KINDS),
  unit: z.string(),
  sources: z.array(z.object({ param: z.string(), factor: z.number() })),
  only_ignition_on: z.boolean(),
  calibrations: z.array(
    z.object({
      valid_from: z.string().nullable(),
      valid_min: z.number().nullable(),
      valid_max: z.number().nullable(),
      table: z.array(z.object({ x: z.number(), y: z.number() })),
    }),
  ),
});

/** Нэг өдөр, нэг үе, хүснэгтийн нэг хэсэгт орсон бичлэгүүд; утга нь параметр × үржүүлэгч (тохируулаагүй). */
export interface Bucket {
  /** Мэдрэгч, өдөр, үеийн дугаар, 0-ээс. */
  sensor: number;
  day: number;
  per: number;
  /** false: зөв хүрээнээс гадуур эсвэл унтраалттай үеийнх. */
  ok: boolean;
  n: number;
  total: number;
  min: number;
  max: number;
  first: number;
  firstAt: number;
  last: number;
  lastAt: number;
}
export interface SensorDay {
  day: number;
  /** Тооцоонд орсон, хасагдсан бичлэг. */
  n: number;
  excluded: number;
  /** null: бүх бичлэг хасагдсан. */
  value: { first: number; last: number; min: number; max: number; avg: number } | null;
}
export interface SensorDays {
  sensor: ReportSensor;
  days: SensorDay[];
}

export function sensorDays(sensors: readonly ReportSensor[], buckets: readonly Bucket[]): SensorDays[] {
  return sensors.map((sensor, i) => {
    const byDay = new Map<number, Bucket[]>();
    for (const b of buckets) if (b.sensor === i) byDay.set(b.day, [...(byDay.get(b.day) ?? []), b]);
    const y = (b: Bucket, v: number): number => calibrate(sensor.calibrations[b.per]?.table ?? [], v);
    const days = [...byDay].sort(([a], [b]) => a - b).map(([day, all]): SensorDay => {
      const used = all.filter((b) => b.ok);
      const count = (list: readonly Bucket[]): number => list.reduce((s, b) => s + b.n, 0);
      const n = count(used);
      const [head] = used;
      if (!head) return { day, n: 0, excluded: count(all), value: null };
      const first = used.reduce((a, b) => (b.firstAt < a.firstAt ? b : a), head);
      const last = used.reduce((a, b) => (b.lastAt > a.lastAt ? b : a), head);
      // Урвуу хүснэгтэд түүхий бага нь бодит их.
      const ends = used.flatMap((b) => [y(b, b.min), y(b, b.max)]);
      return {
        day,
        n,
        excluded: count(all) - n,
        value: {
          first: y(first, first.first),
          last: y(last, last.last),
          min: Math.min(...ends),
          max: Math.max(...ends),
          avg: used.reduce((s, b) => s + b.n * y(b, b.total / b.n), 0) / n,
        },
      };
    });
    return { sensor, days };
  });
}

/** Литр, км-ээр тохируулсан мэдрэгчийг хүний нэгж рүү (ADR-0035). Тэгээс эхэлдэг нэгжүүд тул зөрүү, нийлбэр ч зөв. */
export function localSensors(list: readonly SensorDays[], m: Measures, t: T): SensorDays[] {
  return list.map((s) => {
    const { unit, factor } = localUnit(s.sensor.unit, m, t);
    if (factor === 1 || s.sensor.kind === 'digital') return s;
    return {
      sensor: { ...s.sensor, unit },
      days: s.days.map((d) => {
        const v = d.value;
        return v
          ? { ...d, value: { first: v.first * factor, last: v.last * factor, min: v.min * factor, max: v.max * factor, avg: v.avg * factor } }
          : d;
      }),
    };
  });
}

/** Дундаж нь утгатай төрлүүд: тоолуур, тийм/үгүйд биш. */
const AVERAGED: ReadonlySet<SensorKind> = new Set(['voltage', 'battery', 'fuel_level', 'temperature', 'humidity', 'custom']);
/** Өдрийн эхний, сүүлийн утгын зөрүү нь утгатай төрлүүд. */
const CHANGED: ReadonlySet<SensorKind> = new Set(['odometer', 'engine_hours', 'fuel_level', 'custom']);
const shown = (v: number): number => (Math.abs(v) >= 1 ? Math.round(v * 100) / 100 : Number(v.toPrecision(3)));

/** Ижил нэгжтэй хоёр ба түүнээс олон савны нийлбэр, бүгд утгатай өдрүүдэд. Бага, их нь өөр мөчид тул нэмэгдэхгүй. */
function fuelTotal(list: readonly SensorDays[], t: T): Row[] {
  const tanks = list.filter((s) => s.sensor.kind === 'fuel_level');
  const measure = tanks[0]?.sensor.unit ?? '';
  if (tanks.length < 2 || measure === '' || measure === '%' || tanks.some((s) => s.sensor.unit !== measure)) return [];
  return (tanks[0]?.days ?? []).flatMap(({ day }) => {
    const same = tanks.flatMap((s) => s.days.filter((d) => d.day === day && d.value !== null));
    if (same.length < tanks.length) return [];
    const add = (pick: (v: NonNullable<SensorDay['value']>) => number): number =>
      same.reduce((s, d) => s + (d.value ? pick(d.value) : 0), 0);
    return [[
      t('Нийт түлш ({0} сав)', tanks.length), measure, day,
      shown(add((v) => v.first)), shown(add((v) => v.last)), shown(tidy(add((v) => v.last - v.first))), null, shown(add((v) => v.avg)), null,
      null, null, null,
    ]];
  });
}

/** Машин бүрийн мөр. Мэдрэгчгүй, утга ирээгүй бол шалтгаантай ганц мөр: хоосон хүснэгт «0» гэж ойлгогдохгүй. */
export function sensorRows(who: Row, list: readonly SensorDays[], date: (day: number) => string, t: T = MN): Row[] {
  const empty = (name: Cell, unit: Cell, note: string): Row => [...who, name, unit, null, null, null, null, null, null, null, null, null, note];
  if (list.length === 0) return [empty(null, null, t('Мэдрэгч тохируулаагүй'))];
  const rows = list.flatMap(({ sensor: s, days }): Row[] => {
    const unit = s.unit || null;
    if (days.length === 0) return [empty(s.name, unit, t('Энэ хугацаанд утга ирээгүй'))];
    const cell = (v: number): Cell => (s.kind === 'digital' ? t(v === 0 ? 'Үгүй' : 'Тийм') : shown(v));
    return days.map(({ day, n, excluded, value: v }) => [
      ...who, s.name, unit, date(day),
      ...(v
        ? [
            cell(v.first), cell(v.last), CHANGED.has(s.kind) ? shown(tidy(v.last - v.first)) : null,
            cell(v.min), AVERAGED.has(s.kind) ? shown(v.avg) : null, cell(v.max),
          ]
        : [null, null, null, null, null, null]),
      n, excluded, v ? null : t('Бүх утга хасагдсан: зөв хүрээнээс гадуур эсвэл унтраалттай үеийнх'),
    ]);
  });
  return [...rows, ...fuelTotal(list, t).map(([name = null, unit = null, day, ...rest]) => [...who, name, unit, date(Number(day)), ...rest])];
}

/** Нэг график нэг мэдрэгч: өөр машины, өөр нэгжтэй утгыг нэг тэнхлэгт тавихгүй. */
export const MAX_SENSOR_CHARTS = 12;
export class SensorCharts {
  readonly list: SensorChart[] = [];
  more = 0;
  constructor(private readonly dates: readonly string[]) {}

  add(unit: string, sensors: readonly SensorDays[]): void {
    if (this.dates.length < 2) return;
    for (const { sensor: s, days } of sensors) {
      const at = new Map(days.flatMap((d) => (d.value ? [[d.day, d.value] as const] : [])));
      if (!AVERAGED.has(s.kind) || at.size < 2) continue;
      if (this.list.length === MAX_SENSOR_CHARTS) {
        this.more += 1;
        continue;
      }
      const pick = (key: 'min' | 'max' | 'avg'): (number | null)[] =>
        this.dates.map((_, day) => {
          const v = at.get(day);
          return v ? shown(v[key]) : null;
        });
      this.list.push({ unit, sensor: s.name, measure: s.unit, labels: [...this.dates], min: pick('min'), max: pick('max'), avg: pick('avg') });
    }
  }
}
