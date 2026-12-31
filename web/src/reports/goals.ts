// Тайлангийн зорилго: «Юу мэдэхийг хүсэж байна вэ?» гэдгээр хүснэгтүүдийг нь сонгоно. Мөн тайланг юугаар нь нэрлэх.
import { t } from '@/i18n/t';
import { type Preset, PRESETS, presetDates } from './report-format';
import { type ReportRun, TABLE_GROUPS, type TableKey, TABLES } from './reports-api';

export interface Goal {
  label: string;
  hint: string;
  tables: readonly TableKey[];
}
export const GOALS: readonly Goal[] = [
  {
    label: t('Гүйлт'),
    hint: t('Машин бүр, өдөр бүр хэр явсан, хаанаас хаашаа'),
    tables: ['summary', 'daily', 'trips'],
  },
  {
    label: t('Өмнөх үетэй харьцуулалт'),
    hint: t('Гүйлт өмнөх сар, 7 хоногоос өссөн үү, буурсан уу'),
    tables: ['compare'],
  },
  { label: t('Хурд хэтрэлт'), hint: t('Хэзээ, хаана, хэр удаан хэтрүүлсэн'), tables: ['speeding'] },
  { label: t('Зогсолт#олон'), hint: t('Хаана, хэдэн цагт, хэр удаан зогссон'), tables: ['stops', 'short_stops'] },
  { label: t('Мото цаг'), hint: t('Хөдөлгүүр хэр ажилласан, хэр нь сул зогсолт'), tables: ['engine_hours'] },
  { label: t('Геозонд очсон'), hint: t('Орсон, гарсан цаг, дотор байсан хугацаа'), tables: ['geofence_visits'] },
  {
    label: t('Жолоодлогын үнэлгээ'),
    hint: t('Хэн аюулгүй, хэн хурдтай, огцом явдаг'),
    tables: ['driver_score'],
  },
  { label: t('Жолоочийн оноолт'), hint: t('Аль машинд хэн, хэзээ явсан, хэр хол'), tables: ['driver_assignments'] },
  {
    label: t('Маршрутын биелэлт'),
    hint: t('Төлөвлөснөөсөө хоцорсон эсэх, цэг бүрд хэзээ ирсэн'),
    tables: ['routes', 'route_stops'],
  },
  { label: t('Мэдрэгч#олон'), hint: t('Түлш, хүчдэл, температур өдөр бүрээр'), tables: ['sensors'] },
  {
    label: t('Холболтын асуудал'),
    hint: t('Мэдээлэл тасарсан үе, сүүлийн байршил'),
    tables: ['connection', 'last_data'],
  },
];

export const sameTables = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x) => b.includes(x));

const LABELS = new Map<string, string>(TABLE_GROUPS.flatMap((g) => g.tables.map((x) => [x.key, x.label])));
/** Зорилготой таарвал түүний нэр, үгүй бол эхний хоёр хүснэгт: «Хураангуй, Чат +2». */
export function tablesName(tables: readonly string[]): string {
  const goal = GOALS.find((g) => sameTables(g.tables, tables));
  if (goal) return goal.label;
  const names = TABLES.filter((k) => tables.includes(k)).map((k) => LABELS.get(k) ?? k);
  const more = names.length > 2 ? ` +${String(names.length - 2)}` : '';
  return names.length === 0 ? t('Тайлан#нэг') : `${names.slice(0, 2).join(', ')}${more}`;
}
/** Хүний өгсөн нэр, хуваарийн загварын нэр, эсвэл агуулгаар нь. */
export const runName = (r: Pick<ReportRun, 'name' | 'schedule_name' | 'tables'>): string =>
  r.name ?? r.schedule_name ?? tablesName(r.tables);

/** Маягтыг бөглөх сонголт. */
export interface Start {
  name: string;
  tables: readonly TableKey[];
  order: ReportRun['order'];
  preset: Preset;
  dates: { from: string; to: string };
}
/** Өөр хуудаснаас (`/reports?goal=…`) бэлэн зорилготой нээх. */
export const goalStart = (tables: readonly TableKey[], preset: Exclude<Preset, 'custom'>, now: Date): Start => ({
  name: '',
  tables,
  order: { scope: { all: true, unit_ids: [], group_ids: [] }, speed_limit_kmh: 80, geofence_ids: [] },
  preset,
  dates: presetDates(preset, now),
});
/** «Өнгөрсөн сар»-аар гаргасан байсан бол дахин гаргахад өнөөдрийн өнгөрсөн сар; үгүй бол ижил өдрүүд. */
export function startFrom(r: ReportRun, now: Date): Start {
  const at = new Date(r.created_at);
  const preset = PRESETS.map((p) => p.key).find((k) => {
    if (k === 'custom') return false;
    const d = presetDates(k, at, r.timezone);
    return d.from === r.from_date && d.to === r.to_date;
  });
  return {
    name: r.name ?? '',
    tables: TABLES.filter((k) => r.tables.includes(k)),
    order: r.order,
    preset: preset ?? 'custom',
    dates: preset && preset !== 'custom' ? presetDates(preset, now) : { from: r.from_date, to: r.to_date },
  };
}
