// Машины бүлэг (M06, `/v1/groups`): жагсаах, үүсгэх, засах, устгах, мод болгох. Харагдах бүлэг ба эрхийг API
// шийднэ (бүлгээр хязгаарлагдсан хэрэглэгчид зөвхөн өөрийн мод, харагдахгүй дээд бүлэг → `parent_id: null`).
import { httpText } from '@/ui/http-text';
import { localeTag, t } from '@/i18n/t';
import { z } from 'zod';
import { REQUEST_TIMEOUT_MS, TenantBlockedError, tenantBlockOf } from './load-states';

export const Group = z.object({
  id: z.string(),
  external_id: z.string().nullable().optional(),
  name: z.string(),
  parent_id: z.string().nullable(),
  unit_count: z.number().int().nonnegative(),
});
export type Group = z.infer<typeof Group>;

export interface GroupNode {
  group: Group;
  depth: number;
  /** Дэд бүлгийн тоо (шууд). */
  children: number;
}

export interface Access {
  canEdit: boolean;
  /** `all` — үндсэн түвшинд бүлэг үүсгэж болно; `groups` — зөвхөн харагдах бүлгийн доор. */
  unitAccess: 'all' | 'groups';
}

export class GroupsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'GroupsError';
  }
}

const messageOf = (body: unknown): string | null => {
  const r = z
    .union([
      z.object({ error: z.object({ message: z.string() }) }).transform((x) => x.error.message),
      z.object({ detail: z.string() }).transform((x) => x.detail),
      z
        .object({ message: z.union([z.string(), z.array(z.string())]) })
        .transform((x) => (Array.isArray(x.message) ? x.message.join(', ') : x.message)),
    ])
    .safeParse(body);
  return r.success ? r.data.slice(0, 300) : null;
};

async function call(path: string, init: RequestInit, fetchFn: typeof fetch): Promise<unknown> {
  let res: Response;
  try {
    res = await fetchFn(`/api/v1/${path}`, {
      ...init,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      cache: 'no-store',
    });
  } catch {
    throw new GroupsError(t('Сүлжээ эсвэл хугацаа хэтэрсэн. Дахин оролдоно уу'), 0);
  }
  const block = await tenantBlockOf(res.clone());
  if (block) throw new TenantBlockedError(block);
  const body: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const fallback = res.status === 403 ? t('Бүлэг тохируулах эрх танд алга') : httpText(res.status);
    throw new GroupsError(messageOf(body) ?? fallback, res.status);
  }
  return body;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

function parse<T extends z.ZodType>(schema: T, body: unknown): z.infer<T> {
  const r = schema.safeParse(body);
  if (!r.success) throw new GroupsError(t('Хариуны хэлбэр буруу'), 0);
  return r.data;
}

const Page = z.object({ data: z.array(Group), next_cursor: z.string().nullable() });

/** Бүх харагдах бүлэг (байгууллагад ≤ 1000 — нэг хуудас; хамгаалалтаар 5 хуудас хүртэл). */
export async function listGroups(fetchFn: typeof fetch = fetch): Promise<Group[]> {
  const out: Group[] = [];
  let after: string | null = null;
  for (let i = 0; i < 5; i += 1) {
    const q: string = after ? `&after=${encodeURIComponent(after)}` : '';
    const page = parse(Page, await call(`groups?limit=1000${q}`, {}, fetchFn));
    out.push(...page.data);
    after = page.next_cursor;
    if (!after) break;
  }
  return out;
}

export interface GroupInput {
  name: string;
  parent_id: string | null;
  external_id: string | null;
}

export async function createGroup(g: GroupInput, fetchFn: typeof fetch = fetch): Promise<Group> {
  return parse(Group, await call('groups', json('POST', g), fetchFn));
}

export async function updateGroup(
  id: string,
  patch: Partial<GroupInput>,
  fetchFn: typeof fetch = fetch,
): Promise<Group> {
  return parse(Group, await call(`groups/${encodeURIComponent(id)}`, json('PATCH', patch), fetchFn));
}

export async function deleteGroup(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`groups/${encodeURIComponent(id)}`, { method: 'DELETE' }, fetchFn);
}

export const BriefUnit = z.object({
  id: z.string(),
  name: z.string(),
  plate_number: z.string().nullable().optional(),
  active: z.boolean().optional(),
  group_ids: z.array(z.string()),
});
export type BriefUnit = z.infer<typeof BriefUnit>;
const UnitPage = z.object({ data: z.array(BriefUnit), next_cursor: z.string().nullable() });

/** Харагдах бүх машин (бүлэг оноох сонголтод), хуудсаар; хамгаалалтаар 20 000 хүртэл. */
export async function listBriefUnits(fetchFn: typeof fetch = fetch): Promise<BriefUnit[]> {
  const out: BriefUnit[] = [];
  let after: string | null = null;
  for (let i = 0; i < 20; i += 1) {
    const q: string = after ? `&after=${encodeURIComponent(after)}` : '';
    const page = parse(
      UnitPage,
      await call(`units?limit=1000&fields=id,name,plate_number,active,group_ids${q}`, {}, fetchFn),
    );
    out.push(...page.data);
    after = page.next_cursor;
    if (!after) break;
  }
  return out;
}

/** Бүлэгт машин нэмнэ (API нэг удаад ≤ 500 — хэсэглэнэ). Нэмэгдсэн тоог буцаана. */
export async function addGroupUnits(
  id: string,
  unitIds: readonly string[],
  fetchFn: typeof fetch = fetch,
): Promise<number> {
  let added = 0;
  for (let i = 0; i < unitIds.length; i += 500) {
    const body = await call(
      `groups/${encodeURIComponent(id)}/units`,
      json('POST', { unit_ids: unitIds.slice(i, i + 500) }),
      fetchFn,
    );
    added += parse(z.object({ added: z.number().int() }), body).added;
  }
  return added;
}

export async function removeGroupUnit(id: string, unitId: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`groups/${encodeURIComponent(id)}/units/${encodeURIComponent(unitId)}`, { method: 'DELETE' }, fetchFn);
}

const unitCollator = new Intl.Collator(localeTag(), { sensitivity: 'base', numeric: true });

/** Нэр эсвэл улсын дугаараар хайлт (том жижиг үсэг, зай харгалзахгүй), нэрээр эрэмбэлсэн. */
export function matchUnits(units: readonly BriefUnit[], q: string): BriefUnit[] {
  const needle = q.trim().toLowerCase().replace(/\s+/g, '');
  const hit = (u: BriefUnit) =>
    needle === '' || `${u.name} ${u.plate_number ?? ''}`.toLowerCase().replace(/\s+/g, '').includes(needle);
  return units.filter(hit).sort((a, b) => unitCollator.compare(a.name, b.name));
}

/** `/v1/me`: бүлэг засах эрх (`units.configure`) ба машины хандалт. Алдаа бол зөвхөн харах. */
export async function loadAccess(fetchFn: typeof fetch = fetch): Promise<Access> {
  try {
    const r = z
      .object({ permissions: z.array(z.string()), unit_access: z.enum(['all', 'groups']) })
      .safeParse(await call('me', {}, fetchFn));
    if (r.success) return { canEdit: r.data.permissions.includes('units.configure'), unitAccess: r.data.unit_access };
  } catch {
    // доор
  }
  return { canEdit: false, unitAccess: 'groups' };
}

const collator = new Intl.Collator(localeTag(), { sensitivity: 'base', numeric: true });

/**
 * Модыг дарааллаар (эх, дараа нь дэд бүлгүүд) хавтгай жагсаалт болгоно; ах дүүсийг монгол цагаан толгойгоор.
 * Харагдахгүй эсвэл байхгүй дээд бүлэгтэйг үндсэн түвшинд гаргана. Давталттай өгөгдөлд ч дуусна (зочилсныг алгасна).
 */
export function buildTree(groups: readonly Group[]): GroupNode[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const kids = new Map<string | null, Group[]>();
  for (const g of groups) {
    const parent = g.parent_id !== null && byId.has(g.parent_id) && g.parent_id !== g.id ? g.parent_id : null;
    const list = kids.get(parent) ?? [];
    list.push(g);
    kids.set(parent, list);
  }
  for (const list of kids.values()) list.sort((a, b) => collator.compare(a.name, b.name) || (a.id < b.id ? -1 : 1));
  const out: GroupNode[] = [];
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number) => {
    for (const g of kids.get(parent) ?? []) {
      if (seen.has(g.id)) continue;
      seen.add(g.id);
      out.push({ group: g, depth, children: kids.get(g.id)?.length ?? 0 });
      walk(g.id, depth + 1);
    }
  };
  walk(null, 0);
  // Давталтад орсон (үндсээс хүрэхгүй) бүлгүүд — алдагдуулахгүй.
  for (const g of groups) if (!seen.has(g.id)) out.push({ group: g, depth: 0, children: 0 });
  return out;
}

/** `id` ба түүний бүх дэд бүлэг — дээд бүлэг сонгоход хасна (давталт). */
export function subtreeOf(groups: readonly Group[], id: string): Set<string> {
  const out = new Set([id]);
  for (let changed = true; changed;) {
    changed = false;
    for (const g of groups) {
      if (g.parent_id !== null && out.has(g.parent_id) && !out.has(g.id)) {
        out.add(g.id);
        changed = true;
      }
    }
  }
  return out;
}
