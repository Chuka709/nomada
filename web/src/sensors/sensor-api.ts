// Машины мэдрэгч (M05, ADR-0025): тохиргоо, санал, график. Утгыг API тооцдог; вэб зөвхөн харуулна.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

export const KIND_LABEL = {
  voltage: 'Хүчдэл',
  battery: 'Батарей',
  odometer: 'Гүйлт',
  engine_hours: 'Мото цаг',
  fuel_level: 'Түлш',
  temperature: 'Температур',
  humidity: 'Чийгшил',
  digital: 'Тийм / үгүй',
  custom: 'Бусад',
} as const;
export type SensorKind = keyof typeof KIND_LABEL;
export const SENSOR_KINDS = Object.keys(KIND_LABEL) as SensorKind[];
export const MAX_SENSORS = 30;
export const MAX_SOURCES = 5;
export const MAX_POINTS = 100;

const Source = z.object({ param: z.string(), factor: z.number() });
export type Source = z.infer<typeof Source>;
const Calibration = z.object({
  valid_from: z.string().nullable(),
  valid_min: z.number().nullable(),
  valid_max: z.number().nullable(),
  table: z.array(z.object({ x: z.number(), y: z.number() })),
});
export type Calibration = z.infer<typeof Calibration>;
// Шинэ хувилбарын API-д нэмэгдсэн төрөл жагсаалтыг унагахгүй.
const Kind = z.enum(SENSOR_KINDS as [SensorKind, ...SensorKind[]]).catch('custom');
const Sensor = z.object({
  id: z.string(),
  name: z.string(),
  kind: Kind,
  unit: z.string(),
  sources: z.array(Source),
  only_ignition_on: z.boolean(),
  calibrations: z.array(Calibration),
});
export type Sensor = z.infer<typeof Sensor>;
const SensorList = z.object({ data: z.array(Sensor), timezone: z.string() });
export type SensorList = z.infer<typeof SensorList>;

const Seen = z.object({ param: z.string(), count: z.number(), min: z.number(), max: z.number(), last: z.number() });
export type Seen = z.infer<typeof Seen>;
const Suggestion = z.object({ name: z.string(), kind: Kind, unit: z.string(), sources: z.array(Source) });
export type Suggestion = z.infer<typeof Suggestion>;
const Suggestions = z.object({
  last_message_at: z.string().nullable(),
  params: z.array(Seen),
  suggestions: z.array(Suggestion),
});
export type Suggestions = z.infer<typeof Suggestions>;

const Series = z.object({
  data: z.array(z.object({ time: z.string(), min: z.number(), max: z.number(), last: z.number() })),
  records: z.number(),
  excluded: z.number(),
});
export type Series = z.infer<typeof Series>;

export type Formula = Pick<Sensor, 'sources' | 'only_ignition_on' | 'calibrations'>;
export type SensorInput = Formula & Pick<Sensor, 'name' | 'kind' | 'unit'>;

const base = (unitId: string): string => `units/${encodeURIComponent(unitId)}/sensors`;

export const listSensors = async (unitId: string, fetchFn: typeof fetch = fetch): Promise<SensorList> =>
  parse(SensorList, await call(base(unitId), {}, fetchFn));
export const suggestSensors = async (unitId: string, fetchFn: typeof fetch = fetch): Promise<Suggestions> =>
  parse(Suggestions, await call(`${base(unitId)}/suggestions`, {}, fetchFn));
export const saveSensor = async (
  unitId: string,
  id: string | null,
  body: SensorInput,
  fetchFn: typeof fetch = fetch,
): Promise<Sensor> =>
  parse(
    Sensor,
    await call(
      id ? `${base(unitId)}/${encodeURIComponent(id)}` : base(unitId),
      json(id ? 'PATCH' : 'POST', body),
      fetchFn,
    ),
  );
export const deleteSensor = async (unitId: string, id: string, fetchFn: typeof fetch = fetch): Promise<void> => {
  await call(`${base(unitId)}/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn);
};
export const previewSensor = async (
  unitId: string,
  body: Formula & { from: string; to: string; points: number },
  fetchFn: typeof fetch = fetch,
): Promise<Series> => parse(Series, await call(`${base(unitId)}/preview`, json('POST', body), fetchFn));
