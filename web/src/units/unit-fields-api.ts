// Байгууллагын нэмэлт талбарын тодорхойлолт (машин — M06 `/v1/unit-fields`, цэг — M01 `/v1/place-fields`): жагсаах, нэмэх, засах (нэр, сонголт, дараалал),
// устгах. Түлхүүр ба төрөл үүсгэсний дараа өөрчлөгдөхгүй (API, сан хоёулаа мөрдүүлнэ).
import { httpText } from '@/ui/http-text';
import { localeTag, t } from '@/i18n/t';
import { z } from 'zod';
import { REQUEST_TIMEOUT_MS, TenantBlockedError, tenantBlockOf } from './load-states';
import { FieldDef } from './units-list';

export const FIELD_TYPE_LABEL: Record<FieldDef['type'], string> = {
  text: t('Текст'),
  number: t('Тоо'),
  boolean: t('Тийм / үгүй'),
  date: t('Огноо'),
  select: t('Сонголт'),
};
export const MAX_FIELDS = 50;
export const MAX_OPTIONS = 50;
/** Жагсаалтын хүснэгтэд харагдах нэмэлт баганын тоо (`UnitsTable`-тэй ижил). */
export const LIST_COLUMNS = 3;
export const KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

export class FieldsError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'FieldsError';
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
    throw new FieldsError(t('Сүлжээ эсвэл хугацаа хэтэрсэн. Дахин оролдоно уу'), 0);
  }
  const block = await tenantBlockOf(res.clone());
  if (block) throw new TenantBlockedError(block);
  const body: unknown = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) {
    const fallback = res.status === 403 ? t('Талбар тохируулах эрх танд алга') : httpText(res.status);
    throw new FieldsError(messageOf(body) ?? fallback, res.status);
  }
  return body;
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

function parseDef(body: unknown): FieldDef {
  const r = FieldDef.safeParse(body);
  if (!r.success) throw new FieldsError(t('Хариуны хэлбэр буруу'), 0);
  return r.data;
}

function parseList(body: unknown): FieldDef[] {
  const r = z.object({ data: z.array(FieldDef) }).safeParse(body);
  if (!r.success) throw new FieldsError(t('Хариуны хэлбэр буруу'), 0);
  return r.data.data;
}

export type NewField = Pick<FieldDef, 'key' | 'label' | 'type' | 'options' | 'position'>;
export type FieldPatch = Partial<Pick<FieldDef, 'label' | 'options' | 'position'>>;

/** Нэг төрлийн (машин эсвэл цэг) талбарын API. */
export function fieldsApi(path: 'unit-fields' | 'place-fields' | 'driver-fields') {
  const keyPath = (key: string): string => `${path}/${encodeURIComponent(key)}`;
  return {
    list: async (f: typeof fetch = fetch): Promise<FieldDef[]> => parseList(await call(path, {}, f)),
    create: async (def: NewField, f: typeof fetch = fetch): Promise<FieldDef> => {
      const body = { ...def, ...(def.type === 'select' ? {} : { options: undefined }) };
      return parseDef(await call(path, json('POST', body), f));
    },
    update: async (key: string, patch: FieldPatch, f: typeof fetch = fetch): Promise<FieldDef> =>
      parseDef(await call(keyPath(key), json('PATCH', patch), f)),
    remove: async (key: string, f: typeof fetch = fetch): Promise<void> => {
      await call(keyPath(key), { method: 'DELETE' }, f);
    },
    /** Дарааллыг нэг хүсэлтээр (сервер нэг transaction-аар) — хагас өөрчлөгдөхгүй. */
    saveOrder: async (keys: readonly string[], f: typeof fetch = fetch): Promise<FieldDef[]> =>
      parseList(await call(`${path}/order`, json('PUT', { keys }), f)),
  };
}
export type FieldsApi = ReturnType<typeof fieldsApi>;
export const unitFields = fieldsApi('unit-fields');
export const placeFields = fieldsApi('place-fields');
export const driverFields = fieldsApi('driver-fields');

/** Нэг талбарыг зөөсний дараах түлхүүрүүдийн шинэ дараалал (буруу индекс бол null). */
export function reorder(defs: readonly FieldDef[], from: number, to: number): string[] | null {
  const list = defs.map((d) => d.key);
  const [moved] = list.splice(from, 1);
  if (moved === undefined || to < 0 || to > list.length || from === to) return null;
  list.splice(to, 0, moved);
  return list;
}

const CYR: Record<string, string> = {
  а: 'a',
  б: 'b',
  в: 'v',
  г: 'g',
  д: 'd',
  е: 'e',
  ё: 'yo',
  ж: 'j',
  з: 'z',
  и: 'i',
  й: 'i',
  к: 'k',
  л: 'l',
  м: 'm',
  н: 'n',
  о: 'o',
  ө: 'u',
  п: 'p',
  р: 'r',
  с: 's',
  т: 't',
  у: 'u',
  ү: 'u',
  ф: 'f',
  х: 'kh',
  ц: 'ts',
  ч: 'ch',
  ш: 'sh',
  щ: 'sh',
  ъ: '',
  ы: 'y',
  ь: '',
  э: 'e',
  ю: 'yu',
  я: 'ya',
};

/** Нэрээс түлхүүр санал болгоно: «Даатгал дуусах» → `daatgal_duusakh`. Хэрэглэгч засаж болно. */
export function suggestKey(label: string, taken: readonly string[] = []): string {
  const latin = label.toLocaleLowerCase(localeTag()).replace(/./gu, (c) => CYR[c] ?? c);
  let key = latin
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[0-9_]+/, '')
    .slice(0, 40)
    .replace(/_+$/, '');
  if (key === '') key = 'field';
  let out = key;
  for (let i = 2; taken.includes(out); i += 1) out = `${key.slice(0, 40 - String(i).length - 1)}_${String(i)}`;
  return out;
}

/** Сонголтын textarea (мөр бүр нэг) → цэвэр, давхардалгүй жагсаалт. */
export function parseOptions(text: string): string[] {
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    const o = line.trim();
    if (o !== '') seen.add(o);
  }
  return [...seen];
}
