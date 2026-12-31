// Машины бүртгэлийн мэдээлэл (нэр, дугаар, төрөл, icon, өнгө) — `/api/v1/units` (BFF proxy). Төлөвөөс тусдаа:
// байршил секунд тутам өөрчлөгддөг, бүртгэл ховор. Ачаалж чадахгүй бол газрын зураг анхдагч icon/өнгөөр ажилласаар.
import { t } from '@/i18n/t';
import { z } from 'zod';
import {
  AuthRequiredError,
  MAX_PAGES,
  PAGE_LIMIT,
  REQUEST_TIMEOUT_MS,
  tenantBlockOf,
  TenantBlockedError,
} from './load-states';

export const UnitInfo = z.object({
  id: z.uuid(),
  name: z.string(),
  plate_number: z.string().nullable().optional(),
  type: z.string().optional(),
  icon: z.string().nullable().optional(),
  color: z.string().nullable().optional(),
  active: z.boolean().optional(),
  ignition_sensor: z.string().optional(),
  group_ids: z.array(z.string()).optional(),
  tags: z.array(z.string()).optional(),
});
export type UnitInfo = z.infer<typeof UnitInfo>;

const Page = z.object({ data: z.array(z.unknown()), next_cursor: z.string().nullable() });
const FIELDS = 'name,plate_number,type,icon,color,active,group_ids,ignition_sensor,tags';

/** `icon` хоосон бол төрлөөс (API-ийн `type`) анхдагч icon — дизайн системийн IconPicker-тэй ижил. */
const TYPE_ICON: Record<string, string> = {
  car: 'car',
  truck: 'truck',
  bus: 'bus',
  special: 'excavator',
  trailer: 'trailer',
  motorcycle: 'motorcycle',
};
export function defaultIcon(type: string | undefined): string {
  return TYPE_ICON[type ?? ''] ?? 'pin';
}
export function iconOf(info: UnitInfo | undefined): string {
  return info?.icon ?? defaultIcon(info?.type);
}

export class UnitsInfoError extends Error {
  constructor(message: string, options?: { cause: unknown }) {
    super(message, options);
    this.name = 'UnitsInfoError';
  }
}
/** Машины бүртгэл харах эрхгүй. */
export class UnitsForbiddenError extends UnitsInfoError {}

/**
 * `/api/v1/units`-ийг cursor-оор дуустал татна (газрын зураг, жагсаалт хоёулаа). Мөр бүрийг `schema`-аар шалгана —
 * буруу мөр бүх жагсаалтыг унагахгүй, зөвхөн тэр машин алга болно.
 */
export async function loadUnitRows<T>(
  fields: string,
  schema: z.ZodType<T>,
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const qs = new URLSearchParams({ limit: String(PAGE_LIMIT), fields });
    if (cursor) qs.set('after', cursor);
    let res: Response;
    try {
      res = await fetchFn(`/api/v1/units?${qs.toString()}`, {
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
      });
    } catch (err) {
      throw new UnitsInfoError(t('Машинуудын бүртгэлийг татаж чадсангүй'), { cause: err });
    }
    if (res.status === 401) throw new AuthRequiredError();
    const block = await tenantBlockOf(res);
    if (block) throw new TenantBlockedError(block);
    if (res.status === 403) throw new UnitsForbiddenError(t('Машинуудын бүртгэл: HTTP {0}', '403'));
    if (!res.ok) throw new UnitsInfoError(t('Машинуудын бүртгэл: HTTP {0}', String(res.status)));
    const p = Page.safeParse(await res.json().catch(() => null));
    if (!p.success) throw new UnitsInfoError(t('Машинуудын бүртгэл: хариуны хэлбэр буруу'));
    for (const row of p.data.data) {
      const r = schema.safeParse(row);
      if (r.success) out.push(r.data);
    }
    cursor = p.data.next_cursor;
    if (!cursor) return out;
  }
  throw new UnitsInfoError(t('Машинуудын бүртгэл: {0}-аас олон хуудас', String(MAX_PAGES)));
}

export function loadAllUnits(
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<UnitInfo[]> {
  return loadUnitRows(FIELDS, UnitInfo, fetchFn, timeoutMs);
}
