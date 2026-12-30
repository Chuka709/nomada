// Геозон (M01, `/v1/geofences`): жагсаах, үүсгэх, засах, устгах. Харах — `positions.view`, өөрчлөх — `geofences.edit`.
import { httpText } from '@/ui/http-text';
import { localeTag, t } from '@/i18n/t';
import { z } from 'zod';
import { REQUEST_TIMEOUT_MS, TenantBlockedError, tenantBlockOf } from '@/units/load-states';

const Position = z.tuple([z.number(), z.number()]);
const Geometry = z.discriminatedUnion('type', [
  z.object({ type: z.literal('Polygon'), coordinates: z.array(z.array(Position)).min(1) }),
  z.object({ type: z.literal('MultiPolygon'), coordinates: z.array(z.array(z.array(Position))).min(1) }),
  z.object({ type: z.literal('Point'), coordinates: Position }),
  z.object({ type: z.literal('LineString'), coordinates: z.array(Position).min(2) }),
]);
export type Geometry = z.infer<typeof Geometry>;

export const Geofence = z.object({
  id: z.string(),
  external_id: z.string().nullable().optional(),
  name: z.string(),
  kind: z.enum(['polygon', 'circle', 'corridor']),
  geometry: Geometry,
  radius_m: z.number().nullable().optional(),
  width_m: z.number().nullable().optional(),
  color: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  groups: z.array(z.string()).optional(),
});
export type Geofence = z.infer<typeof Geofence>;
export type Kind = Geofence['kind'];

export const KIND_LABEL: Record<Kind, string> = { polygon: t('Олон өнцөгт'), circle: t('Тойрог'), corridor: t('Зам') };
export const DEFAULT_COLOR = '#0a7a8c';
/** API-ийн хязгаартай ижил. */
export const MAX_VERTICES = 1000;
export const MAX_RADIUS = 100_000;
export const MAX_WIDTH = 10_000;

export class GeofencesError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GeofencesError';
  }
}

const messageOf = (body: unknown): string | null => {
  const r = z
    .union([
      z.object({ error: z.object({ message: z.string() }) }).transform((x) => x.error.message),
      z.object({ detail: z.string() }).transform((x) => x.detail),
    ])
    .safeParse(body);
  return r.success ? r.data.slice(0, 300) : null;
};

const BatchErrors = z.object({
  errors: z.array(z.object({ index: z.number().int().min(0), message: z.string() })).min(1),
});

const hasCode = (body: unknown, code: string): boolean => z.object({ code: z.literal(code) }).safeParse(body).success;
/** Дэмжлэгийн харах горимд хаалттай (ADR-0030). 403 биш: хуудсууд 403-ыг «хэрэглэгчид эрх алга» гэж тайлбарладаг, ажилтныг төөрөгдүүлнэ. */
export const VIEW_ONLY = 423;
export const VIEW_ONLY_TEXT = t('Дэмжлэгийн харах горимд хаалттай');
export const isViewOnly = (body: unknown): boolean => hasCode(body, 'support_view_readonly');

export async function call(
  path: string,
  init: RequestInit,
  fetchFn: typeof fetch,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(`/api/v1/${path}`, {
      ...init,
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    });
  } catch {
    throw new GeofencesError(t('Сүлжээ эсвэл хугацаа хэтэрсэн. Дахин оролдоно уу'), 0);
  }
  const block = await tenantBlockOf(res.clone());
  if (block) throw new TenantBlockedError(block);
  const body: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    if (isViewOnly(body)) throw new GeofencesError(VIEW_ONLY_TEXT, VIEW_ONLY);
    const rows = res.status === 422 ? BatchErrors.safeParse(body) : null;
    if (rows?.success) throw new BatchRejected(rows.data.errors);
    const message =
      res.status === 403
        ? hasCode(body, 'module_not_enabled')
          ? t('Энэ модуль байгууллагад тань идэвхгүй байна')
          : t('Харах эсвэл засах эрх танд алга')
        : (messageOf(body) ?? httpText(res.status));
    throw new GeofencesError(message, res.status);
  }
  return body;
}

export function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new GeofencesError(t('Хариуны хэлбэр буруу'), 0);
  return r.data;
}

export const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

const Page = z.object({ data: z.array(Geofence), next_cursor: z.string().nullable() });

/** Бүх геозон (байгууллагад ≤ 10 000), хуудсаар. */
export async function listGeofences(fetchFn: typeof fetch = fetch): Promise<Geofence[]> {
  const out: Geofence[] = [];
  let after: string | null = null;
  for (let i = 0; i < 11; i += 1) {
    const q: string = after ? `&after=${encodeURIComponent(after)}` : '';
    const page = parse(Page, await call(`geofences?limit=1000${q}`, {}, fetchFn));
    out.push(...page.data);
    after = page.next_cursor;
    if (!after) break;
  }
  return out;
}

export interface GeofenceInput {
  name: string;
  kind: Kind;
  geometry: Geometry;
  radius_m?: number;
  width_m?: number;
  color: string | null;
  description: string | null;
  /** Бүлгүүдийг бүхэлд нь солино. */
  groups?: string[];
}
/** `POST …/batch`-ийн нэг мөрийн алдаа; `index` — илгээсэн жагсаалтын дугаар. */
export class BatchRejected extends Error {
  constructor(readonly rows: { index: number; message: string }[]) {
    super(t('Зарим мөр буруу'));
    this.name = 'BatchRejected';
  }
}
export type GeofencePatch = Partial<Omit<GeofenceInput, 'kind'>>;

export async function createGeofence(g: GeofenceInput, fetchFn: typeof fetch = fetch): Promise<Geofence> {
  return parse(Geofence, await call('geofences', json('POST', g), fetchFn));
}

export type GeofenceBatchItem = GeofenceInput & { external_id?: string };
export async function createGeofences(items: GeofenceBatchItem[], fetchFn: typeof fetch = fetch): Promise<Geofence[]> {
  return parse(z.object({ data: z.array(Geofence) }), await call('geofences/batch', json('POST', { items }), fetchFn))
    .data;
}

export async function updateGeofence(
  id: string,
  patch: GeofencePatch,
  fetchFn: typeof fetch = fetch,
): Promise<Geofence> {
  return parse(Geofence, await call(`geofences/${encodeURIComponent(id)}`, json('PATCH', patch), fetchFn));
}

export async function deleteGeofence(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`geofences/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn);
}

/** `/v1/me`: `geofences.edit` эрх. Алдаа бол зөвхөн харах. */
export async function canEditGeofences(fetchFn: typeof fetch = fetch): Promise<boolean> {
  try {
    const r = z.object({ permissions: z.array(z.string()) }).safeParse(await call('me', {}, fetchFn));
    return r.success && r.data.permissions.includes('geofences.edit');
  } catch {
    return false;
  }
}

const collator = new Intl.Collator(localeTag(), { sensitivity: 'base', numeric: true });

/** Нэр, кодоор хайж нэрээр эрэмбэлнэ. */
export function matchGeofences(list: readonly Geofence[], q: string): Geofence[] {
  const needle = q.trim().toLowerCase();
  return list
    .filter((g) => needle === '' || `${g.name} ${g.external_id ?? ''}`.toLowerCase().includes(needle))
    .sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
}
