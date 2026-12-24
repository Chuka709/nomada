// Мэдрэгчийн тохиргоо, тохируулга (M05, ADR-0025 §1–2). Тооцоолсон утга хадгалагдахгүй: уншихдаа энд тооцно.
import { z } from 'zod';

export const SENSOR_KINDS = [
  'voltage', 'battery', 'odometer', 'engine_hours', 'fuel_level', 'temperature', 'humidity', 'digital', 'custom',
] as const;
export type SensorKind = (typeof SENSOR_KINDS)[number];
export const MAX_SENSORS = 30;
export const MAX_SOURCES = 5;
const MAX_POINTS = 100;
const MAX_CALIBRATIONS = 20;

export interface Point {
  x: number;
  y: number;
}
export interface Source {
  param: string;
  factor: number;
}
export interface Calibration {
  /** null: эхнээс нь. Мэдрэгч, сав солигдсон бол тэр мөчөөс шинэ мөр. */
  valid_from: string | null;
  /** x-ийн хүрээ; гадуур бол утга байхгүй (0 биш). */
  valid_min: number | null;
  valid_max: number | null;
  table: Point[];
}

const num = (name: string) =>
  z.number({ error: `${name}: тоо` }).min(-1e12, { error: `${name}: хэт бага` }).max(1e12, { error: `${name}: хэт их` });

const Sources = z
  .array(
    z.strictObject({
      param: z.string().trim().min(1, { error: 'param: хоосон' }).max(128, { error: 'param: 128 тэмдэгтээс ихгүй' }),
      factor: num('factor').refine((v) => v !== 0, { error: 'factor: 0 байж болохгүй' }).default(1),
    }),
  )
  .min(1, { error: 'sources: параметр сонгоно уу' })
  .max(MAX_SOURCES, { error: `sources: ${String(MAX_SOURCES)}-аас ихгүй` })
  .refine((a) => new Set(a.map((s) => s.param)).size === a.length, { error: 'sources: параметр давхардсан' });

const CalibrationBody = z
  .strictObject({
    valid_from: z.iso.datetime({ offset: true, error: 'valid_from: ISO 8601 цаг' }).nullable().default(null),
    valid_min: num('valid_min').nullable().default(null),
    valid_max: num('valid_max').nullable().default(null),
    table: z
      .array(z.strictObject({ x: num('x'), y: num('y') }))
      .max(MAX_POINTS, { error: `table: ${String(MAX_POINTS)} цэгээс ихгүй` })
      .default([])
      .transform((t) => [...t].sort((a, b) => a.x - b.x)),
  })
  .superRefine((c, ctx) => {
    const fail = (message: string) => {
      ctx.addIssue({ code: 'custom', message });
    };
    if (c.valid_min !== null && c.valid_max !== null && c.valid_min >= c.valid_max) fail('valid_min нь valid_max-аас бага байна');
    if (c.table.length === 1) fail('table: дор хаяж 2 цэг');
    const steps = c.table.slice(1).map((p, i) => ({ dx: p.x - (c.table[i]?.x ?? 0), dy: p.y - (c.table[i]?.y ?? 0) }));
    if (steps.some((s) => s.dx === 0)) fail('table: ижил x давхардсан');
    // Савны хэмжилт нэг чиглэлд л өөрчлөгдөнө; буцсан мөр бол бичилтийн алдаа. График хэсгийн бага, их утга ч үүнээс зөв гарна.
    if (steps.some((s) => s.dy > 0) && steps.some((s) => s.dy < 0)) fail('table: y зөвхөн өсөх эсвэл зөвхөн буурах ёстой');
  });

const Calibrations = z
  .array(CalibrationBody)
  .min(1, { error: 'calibrations: хоосон' })
  .max(MAX_CALIBRATIONS, { error: `calibrations: ${String(MAX_CALIBRATIONS)}-оос ихгүй` })
  .superRefine((a, ctx) => {
    a.forEach((c, i) => {
      const prev = a[i - 1];
      if (i === 0 ? c.valid_from !== null : c.valid_from === null) {
        ctx.addIssue({ code: 'custom', message: 'calibrations: зөвхөн эхний мөр valid_from-гүй байна' });
      } else if (prev?.valid_from && c.valid_from && Date.parse(prev.valid_from) >= Date.parse(c.valid_from)) {
        ctx.addIssue({ code: 'custom', message: 'calibrations: valid_from өсөх дарааллаар, давхардахгүй' });
      }
    });
  });

/** Утгыг тооцоход хэрэгтэй хэсэг: хадгалахаас өмнө шалгаж харахад ч ижил. */
export const Formula = {
  sources: Sources,
  only_ignition_on: z.boolean(),
  calibrations: Calibrations,
};
export const SensorFields = {
  name: z.string().trim().min(1, { error: 'name: хоосон' }).max(60, { error: 'name: 60 тэмдэгтээс ихгүй' }),
  kind: z.enum(SENSOR_KINDS, { error: 'kind: танигдаагүй төрөл' }),
  unit: z.string().trim().max(16, { error: 'unit: 16 тэмдэгтээс ихгүй' }),
  ...Formula,
  show: z.boolean(),
  position: z.number().int().min(0).max(999),
};

/** Лавлах жишээ: schemas/sensors/cases.json. `table` нь x-ээр өссөн. */
export function calibrate(table: readonly Point[], x: number): number {
  const [first] = table;
  const last = table.at(-1);
  if (!first || !last) return x;
  if (x <= first.x) return first.y;
  if (x >= last.x) return last.y;
  const i = table.findIndex((p) => p.x > x);
  const [a, b] = [table[i - 1] ?? first, table[i] ?? last];
  return a.y + ((x - a.x) * (b.y - a.y)) / (b.x - a.x);
}

export interface SensorFormula {
  sources: readonly Source[];
  only_ignition_on: boolean;
  calibrations: readonly Calibration[];
}

/** Нэг параметрийн сүүлийн хэмжилт. */
export interface Reading {
  ms: number;
  value: number;
}
/** `on`: асаалттай эсвэл тодорхойгүй үеийн, `off`: унтраалттай үеийн сүүлийн утга. */
export interface Readings {
  on: Reading | null;
  off: Reading | null;
}

/**
 * Мэдрэгчийн сүүлийн утга ба хэмжсэн цаг. Хамгийн сүүлд ирсэн эх параметрийг авна; зэрэг ирсэн бол дээрх нь.
 * `value: null`: сүүлийн хэмжилт зөв хүрээнээс гадуур — өмнөх утгыг одоогийнх шиг харуулахгүй. Нэг ч хэмжилтгүй бол null.
 */
export function latestValue(
  s: SensorFormula,
  read: (param: string) => Readings | undefined,
  ignitionKnown: boolean,
): { value: number | null; ms: number } | null {
  let best: Reading | null = null;
  for (const src of s.sources) {
    const r = read(src.param);
    const off = s.only_ignition_on && ignitionKnown ? null : (r?.off ?? null);
    for (const x of [r?.on ?? null, off]) {
      if (x && Number.isFinite(x.value * src.factor) && (!best || x.ms > best.ms)) best = { ms: x.ms, value: x.value * src.factor };
    }
  }
  if (!best) return null;
  const { ms, value } = best;
  return { ms, value: valueAt(s.calibrations, value, ms) };
}

/**
 * Нэг бичлэгийн хэмжилт (stream-ийн `Sensor.read`-тэй ижил; schemas/sensors/cases.json-ийн `readings`).
 * undefined — параметр нь ирээгүй; null — ирсэн ч утгагүй: зөв хүрээнээс гадуур эсвэл асаалт унтраалттай.
 * `ignition`: энэ бичлэгийнх; мэдээлэлгүй эсвэл асаалтын утас холбоогүй бол null.
 */
export function readSensor(
  s: SensorFormula,
  read: (param: string) => number | null | undefined,
  ms: number,
  ignition: boolean | null,
): number | null | undefined {
  for (const { param, factor } of s.sources) {
    const raw = read(param);
    const x = raw === null || raw === undefined ? NaN : raw * factor;
    if (!Number.isFinite(x)) continue;
    return s.only_ignition_on && ignition === false ? null : valueAt(s.calibrations, x, ms);
  }
  return undefined;
}
function valueAt(calibrations: readonly Calibration[], x: number, ms: number): number | null {
  const cal = calibrations.findLast((c) => c.valid_from === null || Date.parse(c.valid_from) <= ms);
  const ok = x >= (cal?.valid_min ?? -Infinity) && x <= (cal?.valid_max ?? Infinity);
  return ok ? tidy(calibrate(cal?.table ?? [], x)) : null;
}

/** Хөвөгч таслалын сүүлийг (0.30000000000000004) гаргахгүй. */
export const tidy = (v: number): number => Number(v.toPrecision(10));
