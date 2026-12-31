// Машинуудын жагсаалт (дизайн систем: ScreenUnits): бүртгэл (`/v1/units`) + сүүлийн төлөв (`/v1/states`) + нэмэлт
// талбарын тодорхойлолт (`/v1/unit-fields`). Шүүлт, эрэмбэ клиент талд — tenant-ийн бүх машин аль хэдийн ачаалагдсан
// (газрын зурагтай ижил), хайлт товчлуур бүрт сервер дуудахгүй.
import { localeTag, t } from '@/i18n/t';
import { z } from 'zod';
import { REQUEST_TIMEOUT_MS } from './load-states';
import { hasTag } from './tags';
import { lastSeenMs, statusOf, type UnitState, type UnitStatus } from './unit-state';

export const UnitRecord = z.object({
  id: z.uuid(),
  name: z.string(),
  plate_number: z.string().nullable().optional(),
  type: z.string().optional(),
  icon: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  make: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  year: z.number().nullable().optional(),
  fuel_type: z.string().nullable().optional(),
  active: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
  custom_fields: z.record(z.string(), z.unknown()).optional(),
});
export type UnitRecord = z.infer<typeof UnitRecord>;
export const RECORD_FIELDS = 'name,plate_number,type,icon,color,make,model,year,fuel_type,active,tags,custom_fields';

export const FieldDef = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(['text', 'number', 'boolean', 'date', 'select']),
  options: z.array(z.string()).nullable(),
  position: z.number(),
});
export type FieldDef = z.infer<typeof FieldDef>;

/** Нэмэлт талбарын тодорхойлолт. Эрхгүй/алдаа бол хоосон — жагсаалт нэмэлт баганагүйгээр ажилласаар. */
export async function loadFieldDefs(
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<FieldDef[]> {
  try {
    const res = await fetchFn('/api/v1/unit-fields', { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
    if (!res.ok) return [];
    const body = z.object({ data: z.array(z.unknown()) }).safeParse(await res.json());
    if (!body.success) return [];
    return body.data.data.flatMap((d) => {
      const r = FieldDef.safeParse(d);
      return r.success ? [r.data] : [];
    });
  } catch {
    return [];
  }
}

/** Жагсаалтын төлөв: газрын зургийнхаас гадна «огт холбогдоогүй» (шинэ суурилуулалт — анхаарах). */
export type ListStatus = UnitStatus | 'never';
/** «Анхаарах нь эхэнд» эрэмбэ. */
export const ATTENTION: Record<ListStatus, number> = {
  offline: 0,
  no_gps: 1,
  never: 2,
  idle: 3,
  moving: 4,
  stopped: 5,
};
export const STATUS_FILTERS = ['all', 'moving', 'idle', 'stopped', 'no_gps', 'offline', 'never'] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export interface UnitRow {
  rec: UnitRecord;
  status: ListStatus;
  course: number;
  /** Сүүлийн мессеж (мс); байхгүй бол null. */
  lastSeen: number | null;
  /** Хайлтад: нэр, дугаар, марк, загвар, шошго, текст нэмэлт талбар — жижиг үсгээр. */
  haystack: string;
}

// Хайлтын текст зөвхөн бүртгэлээс — бодит цагийн шинэчлэл бүрт (1 сек) дахин бүтээхгүй.
const haystacks = new WeakMap<UnitRecord, string>();
function haystackOf(rec: UnitRecord): string {
  let h = haystacks.get(rec);
  if (h === undefined) {
    const custom = Object.values(rec.custom_fields ?? {}).filter((v) => typeof v === 'string');
    h = [rec.name, rec.plate_number, rec.make, rec.model, ...(rec.tags ?? []), ...custom]
      .filter((v): v is string => typeof v === 'string' && v !== '')
      .join(' ')
      .toLocaleLowerCase(localeTag());
    haystacks.set(rec, h);
  }
  return h;
}

export function buildRows(records: readonly UnitRecord[], states: readonly UnitState[]): UnitRow[] {
  const byId = new Map(states.map((s) => [s.unit_id, s]));
  return records.map((rec) => {
    const s = byId.get(rec.id);
    const status: ListStatus = !s || s.connection.status === 'never_connected' ? 'never' : statusOf(s);
    return {
      rec,
      status,
      course: s?.position?.course_deg ?? 0,
      lastSeen: s ? lastSeenMs(s) : null,
      haystack: haystackOf(rec),
    };
  });
}

/** Улсын дугаарыг зайгүйгээр ч олно («1234УБА» ↔ «1234 УБА»). */
const squash = (s: string): string => s.replace(/\s+/g, '');

/** `tag` хоосон бол бүх шошго. */
export function filterRows(rows: readonly UnitRow[], q: string, status: StatusFilter, tag = ''): UnitRow[] {
  const needle = squash(q.trim().toLocaleLowerCase(localeTag()));
  return rows.filter(
    (r) =>
      (status === 'all' || r.status === status) &&
      (tag === '' || hasTag(r.rec.tags, tag)) &&
      (needle === '' || squash(r.haystack).includes(needle)),
  );
}

export function countByStatus(rows: readonly UnitRow[]): Record<StatusFilter, number> {
  const out: Record<StatusFilter, number> = {
    all: rows.length,
    moving: 0,
    idle: 0,
    stopped: 0,
    no_gps: 0,
    offline: 0,
    never: 0,
  };
  for (const r of rows) out[r.status] += 1;
  return out;
}

/** Нэрээр (монгол цагаан толгойн дарааллаар, тоог тоогоор). */
export function sortRows(rows: UnitRow[]): UnitRow[] {
  const coll = new Intl.Collator(localeTag(), { numeric: true, sensitivity: 'base' });
  return rows.sort((a, b) => coll.compare(a.rec.name, b.rec.name));
}

/** «одоо», «5 мин», «3 цаг», «2 хоног» — хүснэгтэд товч; бүтэн цагийг title-д. */
export function formatAge(ms: number | null, now: number): string {
  if (ms === null) return '—';
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return t('одоо');
  if (s < 3600) return t('{0} мин', String(Math.floor(s / 60)));
  if (s < 86_400) return t('{0} цаг', String(Math.floor(s / 3600)));
  return t('{0} хоног', String(Math.floor(s / 86_400)));
}

export const FUEL_LABEL: Record<string, string> = {
  gasoline: t('Бензин'),
  diesel: t('Дизель'),
  lpg: t('Шингэрүүлсэн хий'),
  cng: t('Шахсан хий'),
  electric: t('Цахилгаан'),
  hybrid: t('Хайбрид'),
  other: t('Бусад'),
};

/** Нэмэлт талбарын утгыг хүснэгтэд. */
export function formatCustom(def: FieldDef, v: unknown): string {
  if (v === undefined || v === null || v === '') return '—';
  if (def.type === 'boolean') return v === true ? t('Тийм') : v === false ? t('Үгүй') : '—';
  if (typeof v === 'number') return v.toLocaleString(localeTag());
  return typeof v === 'string' ? v : '—';
}
