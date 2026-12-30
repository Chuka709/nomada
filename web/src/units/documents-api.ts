// Машины баримт бичиг (M06, `/v1/unit-documents`): төлөв, хугацааны үг, маягтын шалгалт, хавсралт бэлтгэх.
import { t as tr } from '@/i18n/t';
import { z } from 'zod';
import { call, GeofencesError, parse } from '@/geofences/geofence-api';
import { shrink } from '@/places/photos-api';

export const KINDS = ['insurance', 'inspection', 'permit', 'registration', 'other'] as const;
export type Kind = (typeof KINDS)[number];
export const DOCUMENT_KIND: Record<Kind, string> = {
  insurance: tr('Даатгал'),
  inspection: tr('Техникийн үзлэг'),
  permit: tr('Зөвшөөрөл'),
  registration: tr('Гэрчилгээ'),
  other: tr('Бусад'),
};
const DocumentFile = z.object({
  id: z.string(),
  content_type: z.string(),
  size_bytes: z.number(),
});
export type DocumentFile = z.infer<typeof DocumentFile>;
export const UnitDocument = z.object({
  id: z.string(),
  unit: z.object({
    id: z.string(),
    name: z.string(),
    plate_number: z.string().nullable(),
    type: z.string(),
    icon: z.string().nullable(),
    color: z.string().nullable(),
  }),
  kind: z.enum(KINDS),
  title: z.string().nullable(),
  number: z.string().nullable(),
  issuer: z.string().nullable(),
  issued_on: z.string().nullable(),
  expires_on: z.string().nullable(),
  note: z.string().nullable(),
  state: z.enum(['valid', 'expiring', 'expired', 'replaced', 'no_expiry']),
  days_left: z.number().nullable(),
  files: z.array(DocumentFile),
});
export type UnitDocument = z.infer<typeof UnitDocument>;
export type State = UnitDocument['state'];
const Page = z.object({
  data: z.array(UnitDocument),
  next_cursor: z.string().nullable(),
});
const Summary = z.object({ expired: z.number(), expiring: z.number() });
export type Summary = z.infer<typeof Summary>;

export const MAX_FILES = 10;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
export const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
/** Удаан сүлжээнд 10 МБ файл. */
const UPLOAD_TIMEOUT_MS = 110_000;

export interface Filter {
  unit?: string;
  state?: State | '';
  kind?: Kind | '';
  q?: string;
  replaced?: boolean;
}
export async function listDocuments(f: Filter, after: string | null = null, limit = 50, fetchFn: typeof fetch = fetch) {
  const q = new URLSearchParams({ limit: String(limit) });
  if (f.unit) q.set('unit_id', f.unit);
  if (f.state) q.set('state', f.state);
  if (f.kind) q.set('kind', f.kind);
  if (f.q?.trim()) q.set('q', f.q.trim());
  if (f.replaced) q.set('include_replaced', 'true');
  if (after) q.set('after', after);
  return parse(Page, await call(`unit-documents?${q.toString()}`, {}, fetchFn));
}
export const getSummary = async (fetchFn: typeof fetch = fetch): Promise<Summary> =>
  parse(Summary, await call('unit-documents/summary', {}, fetchFn));

const path = (id: string): string => `unit-documents/${encodeURIComponent(id)}`;
export const fileUrl = (doc: string, file: string): string => `/api/v1/${path(doc)}/files/${encodeURIComponent(file)}`;
const send = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});
export const createDocument = async (unit: string, b: Payload, fetchFn: typeof fetch = fetch): Promise<UnitDocument> =>
  parse(UnitDocument, await call(`units/${encodeURIComponent(unit)}/documents`, send('POST', b), fetchFn));
export const updateDocument = async (id: string, b: Payload, fetchFn: typeof fetch = fetch): Promise<UnitDocument> =>
  parse(UnitDocument, await call(path(id), send('PATCH', b), fetchFn));
export async function deleteDocument(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(path(id), { method: 'DELETE' }, fetchFn);
}
export async function addFile(id: string, file: Blob, fetchFn: typeof fetch = fetch): Promise<DocumentFile> {
  const init = {
    method: 'POST',
    headers: { 'content-type': file.type },
    body: file,
  };
  return parse(DocumentFile, await call(`${path(id)}/files`, init, fetchFn, UPLOAD_TIMEOUT_MS));
}
export async function deleteFile(id: string, file: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`${path(id)}/files/${encodeURIComponent(file)}`, { method: 'DELETE' }, fetchFn);
}

/** PDF хэвээрээ; зураг багасаж, EXIF (авсан байршил) нь арилна. */
export async function prepareFile(file: File): Promise<Blob> {
  if (file.type !== 'application/pdf') return shrink(file);
  if (file.size > MAX_PDF_BYTES) throw new GeofencesError(tr('«{0}» 10 МБ-аас том байна', file.name), 0);
  return file;
}
export const fileSize = (bytes: number): string =>
  bytes < 1_000_000
    ? tr('{0} КБ', String(Math.max(1, Math.round(bytes / 1000))))
    : tr('{0} МБ', (bytes / 1_000_000).toFixed(1));

/** «Зөвшөөрөл · Хот хооронд»; «Бусад» төрөлд зөвхөн нэр нь. */
export const documentName = (d: Pick<UnitDocument, 'kind' | 'title'>): string =>
  d.kind === 'other' && d.title ? d.title : d.title ? `${DOCUMENT_KIND[d.kind]} · ${d.title}` : DOCUMENT_KIND[d.kind];

export function expiryText(d: Pick<UnitDocument, 'state' | 'days_left'>): string {
  if (d.state === 'replaced') return tr('Сунгасан');
  if (d.days_left === null) return tr('Хугацаагүй');
  if (d.days_left < 0) return tr('{0} хоног хэтэрсэн', String(-d.days_left));
  return d.days_left === 0 ? tr('Өнөөдөр дуусна') : tr('{0} хоног үлдсэн', String(d.days_left));
}
/** Анхаарал татах төлөвт л өнгө. */
export const expiryTone = (s: State): string =>
  s === 'expired' ? ' inv-tag--overdue' : s === 'expiring' ? ' inv-tag--open' : '';

export interface Values {
  kind: Kind;
  title: string;
  number: string;
  issuer: string;
  issued_on: string;
  expires_on: string;
  note: string;
}
export const EMPTY: Values = {
  kind: 'insurance',
  title: '',
  number: '',
  issuer: '',
  issued_on: '',
  expires_on: '',
  note: '',
};
export type Payload = { kind: Kind } & Record<Exclude<keyof Values, 'kind'>, string | null>;
export const fromDocument = (d: UnitDocument): Values => ({
  kind: d.kind,
  title: d.title ?? '',
  number: d.number ?? '',
  issuer: d.issuer ?? '',
  issued_on: d.issued_on ?? '',
  expires_on: d.expires_on ?? '',
  note: d.note ?? '',
});
/** Сунгалт: ижил төрөл, нэр (хуучнаа солих нөхцөл), олгогч; шинэ нь хуучны дараагийн өдрөөс. */
export function renewalOf(d: UnitDocument): Values {
  const next = d.expires_on ? new Date(Date.parse(d.expires_on) + 86_400_000).toISOString().slice(0, 10) : '';
  return {
    ...EMPTY,
    kind: d.kind,
    title: d.title ?? '',
    issuer: d.issuer ?? '',
    issued_on: next,
  };
}
export type Errors = Partial<Record<keyof Values, string>>;
/** `renews` — сунгаж буй баримтын хугацаа: шинэ нь үүнээс хойш дуусаж байж хуучныг солино. */
export function toPayload(
  v: Values,
  renews: string | null = null,
): { ok: true; body: Payload } | { ok: false; errors: Errors } {
  const t = (s: string): string | null => s.trim() || null;
  const errors: Errors = {};
  if (v.kind === 'other' && !t(v.title)) errors.title = tr('Баримтын нэрийг бичнэ үү');
  if (v.issued_on && v.expires_on && v.expires_on < v.issued_on) errors.expires_on = tr('Олгосон өдрөөс өмнө байна');
  if (renews && v.expires_on <= renews)
    errors.expires_on = v.expires_on
      ? tr('Одоогийн хугацаанаас ({0}) хойш байна', renews)
      : tr('Шинэ дуусах өдрийг оруулна уу');
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    body: {
      kind: v.kind,
      title: t(v.title),
      number: t(v.number),
      issuer: t(v.issuer),
      issued_on: v.issued_on || null,
      expires_on: v.expires_on || null,
      note: t(v.note),
    },
  };
}
