// Хэрэглэгчийн харж болох бүх машины сүүлийн төлөв: `/api/v1/states`-ийг cursor-оор дуустал (BFF proxy).
import { t } from '@/i18n/t';
import { parseStates, StatePage, type UnitState } from './unit-state';

export const PAGE_LIMIT = 1000;
/** 50 × 1000 = 50k машин — үүнээс олон бол cursor эргэлдэж байна гэж үзнэ. */
export const MAX_PAGES = 50;
export const REQUEST_TIMEOUT_MS = 15_000;

export class AuthRequiredError extends Error {
  constructor() {
    super(t('Нэвтрэх шаардлагатай'));
    this.name = 'AuthRequiredError';
  }
}

/** Харилцагч блоклогдсон (API 402/403 + `code`, docs/07): газрын зургийн оронд мэдэгдэл харуулна. */
export type TenantBlock = 'soft_blocked' | 'suspended';
const BLOCK_CODES: Record<string, TenantBlock> = {
  tenant_soft_blocked: 'soft_blocked',
  tenant_suspended: 'suspended',
};

export class TenantBlockedError extends Error {
  constructor(readonly block: TenantBlock) {
    super(block === 'soft_blocked' ? t('Төлбөр хоцорсон') : t('Эрх түдгэлзсэн'));
    this.name = 'TenantBlockedError';
  }
}

/** 402/403-ийн хариунаас tenant-ийн блок (бусад бол null). Body уншиж чадахгүй бол null. */
export async function tenantBlockOf(res: Response): Promise<TenantBlock | null> {
  if (res.status !== 402 && res.status !== 403) return null;
  try {
    const body: unknown = await res.clone().json();
    const code = typeof body === 'object' && body !== null ? (body as { code?: unknown }).code : undefined;
    return typeof code === 'string' ? (BLOCK_CODES[code] ?? null) : null;
  } catch {
    return null;
  }
}

export class StatesError extends Error {
  constructor(message: string, options?: { cause: unknown }) {
    super(message, options);
    this.name = 'StatesError';
  }
}
/** Машин харах эрхгүй хэрэглэгч (жишээ нь нягтлан): алдаа биш, хэсгийг нь нуухад. */
export class StatesForbiddenError extends StatesError {}

export async function loadAllStates(
  fetchFn: typeof fetch = fetch,
  timeoutMs: number = REQUEST_TIMEOUT_MS,
): Promise<{ states: UnitState[]; rejected: number }> {
  const states: UnitState[] = [];
  let rejected = 0;
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const qs = new URLSearchParams({ limit: String(PAGE_LIMIT) });
    if (cursor) qs.set('after', cursor);
    let res: Response;
    try {
      res = await fetchFn(`/api/v1/states?${qs.toString()}`, {
        signal: AbortSignal.timeout(timeoutMs),
        cache: 'no-store',
      });
    } catch (err) {
      throw new StatesError(t('Машинуудын байршлыг татаж чадсангүй (сүлжээ эсвэл хугацаа хэтэрсэн)'), { cause: err });
    }
    if (res.status === 401) throw new AuthRequiredError();
    const block = await tenantBlockOf(res);
    if (block) throw new TenantBlockedError(block);
    if (res.status === 403) throw new StatesForbiddenError(t('Машинуудын байршлыг харах эрхгүй байна'));
    if (!res.ok) throw new StatesError(t('Машинуудын байршил: HTTP {0}', String(res.status)));
    let body: unknown;
    try {
      body = await res.json();
    } catch (err) {
      throw new StatesError(t('Машинуудын байршил: хариу JSON биш'), { cause: err });
    }
    const p = StatePage.safeParse(body);
    if (!p.success) throw new StatesError(t('Машинуудын байршил: хариуны хэлбэр буруу'));
    const parsed = parseStates(p.data.data);
    states.push(...parsed.states);
    rejected += parsed.rejected;
    cursor = p.data.next_cursor;
    if (!cursor) return { states, rejected };
  }
  throw new StatesError(t('Машинуудын байршил: {0}-аас олон хуудас', String(MAX_PAGES)));
}
