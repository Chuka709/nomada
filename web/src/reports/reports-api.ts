// Тайлан (M03, ADR-0020, `/v1/reports/runs`): захиалах, төлөв асуух, мөр унших, файл татах. Эрх — `reports.view`.
import { t as tr } from '@/i18n/t';
import { z } from 'zod';
import { ITEM_LABEL, type Module } from '@/billing/module-text';
import { call, GeofencesError, isViewOnly, json, parse, VIEW_ONLY, VIEW_ONLY_TEXT } from '@/geofences/geofence-api';

export const TABLE_GROUPS = [
  {
    title: tr('Аялал, зогсолт'),
    tables: [
      { key: 'summary', label: tr('Хураангуй'), hint: tr('Машин бүрийн нийт гүйлт, хугацаа, хурд') },
      {
        key: 'compare',
        label: tr('Өмнөх үетэй харьцуулалт'),
        hint: tr('Гүйлт, явсан хугацаа, аялал өмнөх сар, өмнөх 7 хоногоос хэр өөрчлөгдсөн'),
      },
      { key: 'daily', label: tr('Өдрөөр'), hint: tr('Өдөр бүрийн гүйлт, хугацаа, хурд') },
      { key: 'trips', label: tr('Аялал'), hint: tr('Хаанаас хаашаа, хэр хол, ямар хурдтай') },
      { key: 'stops', label: tr('Зогсолт#олон'), hint: tr('Машинд тохируулсан хугацаанаас удаан (ердийн 5 минут)') },
      { key: 'short_stops', label: tr('Түр зогсолт'), hint: tr('30 секундээс удаан ч зогсолтод тооцохгүй богино') },
      { key: 'unfinished_trips', label: tr('Дуусаагүй аялал'), hint: tr('Хугацааны зааг дээр тасарсан') },
    ],
  },
  {
    title: tr('Хяналт'),
    tables: [
      { key: 'speeding', label: tr('Хурд хэтрэлт'), hint: tr('Хэзээ, хаана, хэр удаан хэтрүүлсэн') },
      { key: 'geofence_visits', label: tr('Геозонд очсон'), hint: tr('Орсон, гарсан цаг, дотор байсан хугацаа') },
      {
        key: 'engine_hours',
        label: tr('Мото цаг'),
        hint: tr('Хөдөлгөөнтэй ба сул зогсолт. Асаалтын мэдрэгч хэрэгтэй'),
      },
      { key: 'events', label: tr('Үйл явдал#олон'), hint: tr('Анхааруулгын дүрмээр бүртгэгдсэн') },
      {
        key: 'sensors',
        label: tr('Мэдрэгч#олон'),
        hint: tr('Түлш, хүчдэл, температур: өдрийн эхний, сүүлийн, бага, их'),
      },
    ],
  },
  {
    title: tr('Маршрут, хүргэлт'),
    tables: [
      { key: 'routes', label: tr('Маршрутын биелэлт'), hint: tr('Төлөвлөсөн ба бодит цаг, зай, хүргэлтийн тоо') },
      { key: 'route_stops', label: tr('Маршрутын цэг'), hint: tr('Цэг бүрд хэзээ ирсэн, хоцорсон, хэр удсан') },
    ],
  },
  {
    title: tr('Жолооч'),
    tables: [
      {
        key: 'driver_score',
        label: tr('Жолоодлогын үнэлгээ'),
        hint: tr('Жолооч бүрийн оноо: хурд хэтрүүлсэн хугацаа, огцом үйлдлээр'),
      },
      {
        key: 'driver_assignments',
        label: tr('Жолоочийн оноолт'),
        hint: tr('Аль машинд хэн, хэзээ явсан, хэр хол. Жолоочгүй явсан нь ч'),
      },
      { key: 'chat', label: tr('Чат'), hint: tr('Машинд явж байхдаа бичилцсэн мессеж, уншсан эсэх') },
    ],
  },
  {
    title: tr('Төхөөрөмж'),
    tables: [
      { key: 'connection', label: tr('Холболтын асуудал'), hint: tr('Мэдээлэл тасарсан, GPS ажиллаагүй үе') },
      { key: 'last_data', label: tr('Сүүлийн мэдээлэл'), hint: tr('Машин бүрийн сүүлийн байршил, төлөв') },
    ],
  },
] as const;
export type TableKey = (typeof TABLE_GROUPS)[number]['tables'][number]['key'];
export const TABLES: readonly TableKey[] = TABLE_GROUPS.flatMap((g) => g.tables.map((t) => t.key));
const TABLE_PERMISSION: Partial<Record<TableKey, string>> = {
  geofence_visits: 'positions.view',
  events: 'positions.view',
  last_data: 'positions.view',
  sensors: 'positions.view',
  routes: 'orders.manage',
  route_stops: 'orders.manage',
  driver_score: 'drivers.view',
  driver_assignments: 'drivers.view',
  chat: 'chat.use',
};
const NEEDS: Record<string, string> = {
  'positions.view': tr('Байршил харах эрх хэрэгтэй'),
  'orders.manage': tr('Захиалга харах эрх хэрэгтэй'),
  'drivers.view': tr('Жолооч харах эрх хэрэгтэй'),
  'chat.use': tr('Чатын эрх хэрэгтэй'),
};
const TABLE_MODULE: Partial<Record<TableKey, Module>> = {
  geofence_visits: 'alerts',
  events: 'alerts',
  routes: 'delivery',
  route_stops: 'delivery',
  chat: 'delivery',
};
/** Энэ хүснэгтийг яагаад сонгож болохгүй; болох бол null. `permissions` null бол мэдэгдэхгүй: эцсийн шалгалт серверт. */
export function tableBlocked(
  k: TableKey,
  permissions: ReadonlySet<string> | null,
  modules: readonly string[] | null,
): string | null {
  const need = TABLE_MODULE[k];
  if (need && modules && !modules.includes(need)) return tr('«{0}» модуль идэвхгүй', ITEM_LABEL[need]);
  const permission = TABLE_PERMISSION[k];
  return permission === undefined || !permissions || permissions.has(permission) ? null : (NEEDS[permission] ?? null);
}

const Cell = z.union([z.string(), z.number(), z.null()]);
export type Cell = z.infer<typeof Cell>;
const Column = z.object({
  key: z.string(),
  label: z.string(),
  type: z.string(),
});
export type Column = z.infer<typeof Column>;
const Table = z.object({
  key: z.string(),
  title: z.string(),
  columns: z.array(Column),
  rows: z.number(),
  total: z.array(Cell).nullable(),
});
export type ReportTable = z.infer<typeof Table>;
const Chart = z.object({
  key: z.string(),
  title: z.string(),
  unit: z.string(),
  kind: z.enum(['day', 'unit']),
  series: z.array(z.string()),
  labels: z.array(z.string()),
  /** `[цуврал][шошго]`. */
  values: z.array(z.array(z.number())),
  more: z.number(),
});
export type ReportChart = z.infer<typeof Chart>;
const Days = z.array(z.number().nullable());
const SensorChart = z.object({
  unit: z.string(),
  sensor: z.string(),
  measure: z.string(),
  labels: z.array(z.string()),
  /** Утгагүй өдөр null. */
  min: Days,
  max: Days,
  avg: Days,
});
export type ReportSensorChart = z.infer<typeof SensorChart>;
const LonLat = z.tuple([z.number(), z.number()]);
const MapUnit = z.object({
  id: z.string(),
  name: z.string(),
  lines: z.array(z.array(LonLat)),
  gaps: z.array(z.array(LonLat)),
  /** `[lon, lat, эхлэл мс, төгсгөл мс]`. */
  stops: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])),
  stops_hidden: z.number(),
});
export type ReportMapUnit = z.infer<typeof MapUnit>;
/** Сул зогсолтын норм (л/цаг), литрийн үнэ. Хуучин API буцаадаггүй. */
const idleFuel = { idle_fuel_lph: z.number().nullish(), fuel_price: z.number().nullish() };
const Template = z.object({
  id: z.string(),
  name: z.string(),
  period: z.enum(['yesterday', 'today', 'week', 'month', 'last_month']),
  tables: z.array(z.string()),
  scope: z.object({ all: z.boolean(), unit_ids: z.array(z.string()), group_ids: z.array(z.string()) }),
  speed_limit_kmh: z.number(),
  ...idleFuel,
  geofence_ids: z.array(z.string()),
  author: z.string().nullable(),
  can_edit: z.boolean(),
});
export type ReportTemplate = z.infer<typeof Template>;
export interface TemplateInput extends Pick<
  ReportTemplate,
  'name' | 'period' | 'scope' | 'speed_limit_kmh' | 'geofence_ids'
> {
  tables: TableKey[];
  idle_fuel_lph?: number | null | undefined;
  fuel_price?: number | null | undefined;
}
const Run = z.object({
  id: z.string(),
  /** Захиалахад өгсөн нэр. */
  name: z.string().nullable(),
  /** Дахин гаргах сонголт. */
  order: z.object({
    scope: z.object({ all: z.boolean(), unit_ids: z.array(z.string()), group_ids: z.array(z.string()) }),
    speed_limit_kmh: z.number(),
    ...idleFuel,
    geofence_ids: z.array(z.string()),
  }),
  tables: z.array(z.string()),
  /** Хуваариар гарсан бол загварын нэр. */
  schedule_name: z.string().nullable(),
  scope_label: z.string(),
  units_total: z.number(),
  units_done: z.number(),
  from_date: z.string(),
  to_date: z.string(),
  timezone: z.string(),
  status: z.enum(['queued', 'running', 'done', 'failed', 'cancelled']),
  error: z.string().nullable(),
  result: z
    .object({
      /** Хүснэгтийн утгын нэгж; хуучин тайланд алга. */
      measures: z.object({ distance: z.enum(['km', 'mi']) }).optional(),
      /** Харьцуулсан өмнөх үе. */
      previous: z.object({ from_date: z.string(), to_date: z.string() }).optional(),
      units: z.number(),
      units_hidden: z.number(),
      units_without_data: z.number(),
      tables: z.array(Table),
      charts: z.array(Chart),
      sensor_charts: z.array(SensorChart).default([]),
      sensor_charts_more: z.number().default(0),
      map: z.boolean(),
      pdf: z.boolean(),
    })
    .nullable(),
  created_at: z.string(),
  finished_at: z.string().nullable(),
  expires_at: z.string(),
});
export type ReportRun = z.infer<typeof Run>;
export interface ReportOrder {
  name?: string;
  tables: TableKey[];
  scope: { all: boolean; unit_ids: string[]; group_ids: string[] };
  from_date: string;
  to_date: string;
  speed_limit_kmh?: number;
  idle_fuel_lph?: number | null | undefined;
  fuel_price?: number | null | undefined;
  /** Хоосон — бүх геозон. */
  geofence_ids?: string[];
}

/** `/v1/me`-ээс. Уншиж чадаагүй бол null. */
export async function myPermissions(fetchFn: typeof fetch = fetch): Promise<ReadonlySet<string> | null> {
  try {
    const r = z.object({ permissions: z.array(z.string()) }).safeParse(await call('me', {}, fetchFn));
    return r.success ? new Set(r.data.permissions) : null;
  } catch {
    return null;
  }
}

const RUNS = 'reports/runs';
const FILE_TIMEOUT_MS = 120_000;

export const listRuns = async (fetchFn: typeof fetch = fetch): Promise<ReportRun[]> =>
  parse(z.object({ data: z.array(Run) }), await call(RUNS, {}, fetchFn)).data;
export const getRun = async (id: string, fetchFn: typeof fetch = fetch): Promise<ReportRun> =>
  parse(Run, await call(`${RUNS}/${id}`, {}, fetchFn));
export const createRun = async (o: ReportOrder, fetchFn: typeof fetch = fetch): Promise<ReportRun> =>
  parse(Run, await call(RUNS, json('POST', o), fetchFn));
export const cancelRun = async (id: string, fetchFn: typeof fetch = fetch): Promise<ReportRun> =>
  parse(Run, await call(`${RUNS}/${id}/cancel`, { method: 'POST' }, fetchFn));

const Page = z.object({
  page: z.number(),
  pages: z.number(),
  data: z.array(z.array(Cell)),
});
export type ReportPage = z.infer<typeof Page>;
export const getPage = async (
  id: string,
  table: string,
  page: number,
  fetchFn: typeof fetch = fetch,
): Promise<ReportPage> => parse(Page, await call(`${RUNS}/${id}/tables/${table}?page=${String(page)}`, {}, fetchFn));

export const getMap = async (id: string, fetchFn: typeof fetch = fetch): Promise<ReportMapUnit[]> =>
  parse(z.object({ units: z.array(MapUnit) }), await call(`${RUNS}/${id}/map`, {}, fetchFn, FILE_TIMEOUT_MS)).units;

const TEMPLATES = 'reports/templates';
export const listTemplates = async (fetchFn: typeof fetch = fetch): Promise<ReportTemplate[]> =>
  parse(z.object({ data: z.array(Template) }), await call(TEMPLATES, {}, fetchFn)).data;
/** `id` — null бол шинэ. */
export const saveTemplate = async (
  t: TemplateInput,
  id: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<ReportTemplate> =>
  parse(Template, await call(id ? `${TEMPLATES}/${id}` : TEMPLATES, json(id ? 'PUT' : 'POST', t), fetchFn));
export const deleteTemplate = async (id: string, fetchFn: typeof fetch = fetch): Promise<void> => {
  await call(`${TEMPLATES}/${id}`, { method: 'DELETE' }, fetchFn);
};

const Schedule = z.object({
  id: z.string(),
  template_id: z.string(),
  template_name: z.string(),
  frequency: z.enum(['daily', 'weekly', 'monthly']),
  weekday: z.number().nullable(),
  month_day: z.number().nullable(),
  hour: z.number(),
  timezone: z.string(),
  enabled: z.boolean(),
  next_run_at: z.string().nullable(),
  last_run_at: z.string().nullable(),
  author: z.string().nullable(),
  recipients: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      /** Сүүлийн илгээлт. */
      state: z.enum(['sent', 'pending', 'failed']).nullable(),
      error: z.string().nullable(),
    }),
  ),
  can_edit: z.boolean(),
  mine: z.boolean(),
});
export type ReportSchedule = z.infer<typeof Schedule>;
export interface ScheduleInput extends Pick<
  ReportSchedule,
  'template_id' | 'frequency' | 'weekday' | 'month_day' | 'hour' | 'enabled'
> {
  recipient_ids: string[];
}
const Person = z.object({ id: z.string(), name: z.string(), email: z.string(), me: z.boolean() });
export type ReportPerson = z.infer<typeof Person>;

const SCHEDULES = 'reports/schedules';
export const listSchedules = async (fetchFn: typeof fetch = fetch): Promise<ReportSchedule[]> =>
  parse(z.object({ data: z.array(Schedule) }), await call(SCHEDULES, {}, fetchFn)).data;
export const listRecipients = async (fetchFn: typeof fetch = fetch): Promise<ReportPerson[]> =>
  parse(z.object({ data: z.array(Person) }), await call('reports/recipients', {}, fetchFn)).data;
export const saveSchedule = async (
  s: ScheduleInput,
  id: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<ReportSchedule> =>
  parse(Schedule, await call(id ? `${SCHEDULES}/${id}` : SCHEDULES, json(id ? 'PUT' : 'POST', s), fetchFn));
export const deleteSchedule = async (id: string, fetchFn: typeof fetch = fetch): Promise<void> => {
  await call(`${SCHEDULES}/${id}`, { method: 'DELETE' }, fetchFn);
};
export const leaveSchedule = async (id: string, fetchFn: typeof fetch = fetch): Promise<void> => {
  await call(`${SCHEDULES}/${id}/recipients/me`, { method: 'DELETE' }, fetchFn);
};

/** Файлыг санах ойд татна: алдааг (эрх хасагдсан, сан унтарсан) хуудсан дээр харуулахын тулд. */
export async function downloadFile(
  id: string,
  format: 'xlsx' | 'pdf' | 'csv',
  table: string,
  fetchFn: typeof fetch = fetch,
): Promise<Blob> {
  const q = format === 'csv' ? `format=csv&table=${table}` : `format=${format}`;
  let res: Response;
  try {
    res = await fetchFn(`/api/v1/${RUNS}/${id}/file?${q}`, {
      signal: AbortSignal.timeout(FILE_TIMEOUT_MS),
      cache: 'no-store',
    });
    if (res.ok) return await res.blob();
  } catch {
    throw new GeofencesError(tr('Сүлжээ эсвэл хугацаа хэтэрсэн. Дахин оролдоно уу'), 0);
  }
  if (res.status === 403 && isViewOnly(await res.json().catch(() => null))) {
    throw new GeofencesError(VIEW_ONLY_TEXT, VIEW_ONLY);
  }
  if (res.status === 403) throw new GeofencesError(tr('Энэ тайлангийн зарим машиныг харах эрх тань хасагдсан'), 403);
  if (res.status === 404) throw new GeofencesError(tr('Файл олдсонгүй. Тайланг дахин гаргана уу'), 404);
  throw new GeofencesError(tr('Файл татаж чадсангүй (HTTP {0})', String(res.status)), res.status);
}
