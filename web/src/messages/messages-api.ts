// M01 «Мессежийн түүх»: `/v1/units/{id}/messages`-аас хуудсаар татах ба CSV болгох. React-гүй, тестлэгдэхүйц.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { MessageNetwork, operatorName } from '@/network/network-text';
import { dateTime, inputMs, userZone } from '@/ui/zone';
import { AuthRequiredError, REQUEST_TIMEOUT_MS, TenantBlockedError, tenantBlockOf } from '@/units/load-states';
import { distance, speedUnit } from '@/ui/units';

export const PAGE = 200;
const EXPORT_PAGE = 5000;
/** Excel-ийн нэг хуудас 1 048 576 мөр. */
export const EXPORT_MAX_ROWS = 1_000_000;
export const MAX_RANGE_MS = 31 * 24 * 3600_000;

export class MessagesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MessagesError';
  }
}

const Message = z.object({
  packet_id: z.string(),
  record_index: z.number(),
  device_time: z.string(),
  server_time: z.string(),
  protocol: z.string(),
  position: z
    .object({
      lat: z.number(),
      lon: z.number(),
      altitude_m: z.number().nullable(),
      speed_kmh: z.number().nullable(),
      course_deg: z.number().nullable(),
      satellites: z.number().nullable(),
      hdop: z.number().nullable(),
      valid: z.boolean(),
    })
    .nullable(),
  quality: z.string().nullable(),
  ignition: z.boolean().nullable(),
  late: z.boolean(),
  network: MessageNetwork,
  params: z.record(z.string(), z.union([z.number(), z.string()])),
});
export type Message = z.infer<typeof Message>;
/** Цаг давтагдаж болно (нэг секундэд хоёр мессеж) — мөрийн түлхүүр нь пакет доторх байр. */
export const messageKey = (m: Message): string => `${m.packet_id}:${String(m.record_index)}`;
const Page = z.object({ data: z.array(Message), next_cursor: z.string().nullable() });
export type MessagePage = z.infer<typeof Page>;
const Params = z.object({
  data: z.array(z.object({ name: z.string(), count: z.number(), numeric: z.boolean().optional() })),
  truncated: z.boolean(),
});

export interface Range {
  from: Date;
  to: Date;
}
export type Order = 'asc' | 'desc';
interface Opts {
  fetchFn?: typeof fetch;
  signal?: AbortSignal;
}

const Detail = z.object({ detail: z.string() });

async function getJson<T>(path: string, schema: z.ZodType<T>, opts: Opts, send?: object): Promise<T> {
  let res: Response;
  let body: unknown;
  try {
    const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
    res = await (opts.fetchFn ?? fetch)(path, {
      signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout,
      cache: 'no-store',
      ...(send && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(send) }),
    });
    const text = await res.clone().text();
    body = text === '' ? null : (JSON.parse(text) as unknown);
  } catch (err) {
    if (opts.signal?.aborted) throw err;
    if (!(err instanceof SyntaxError)) {
      throw new MessagesError(t('Сүлжээ эсвэл хугацаа хэтэрсэн. Дахин оролдоно уу'));
    }
    throw new MessagesError(t('Хариуны хэлбэр буруу'));
  }
  if (res.status === 401) throw new AuthRequiredError();
  const block = await tenantBlockOf(res);
  if (block) throw new TenantBlockedError(block);
  if (!res.ok) {
    // Хязгаарт хүрсэн (429), хэт олон цэг (422): API хэрэглэгчийн хэлээр юу хийхийг хэлнэ.
    const limit = res.status === 429 || res.status === 422 ? Detail.safeParse(body).data?.detail : undefined;
    if (limit) throw new MessagesError(limit);
    throw new MessagesError(
      res.status === 404
        ? t('Машин олдсонгүй эсвэл харах эрх танд алга')
        : res.status === 403
          ? t('Мессежийн түүх харах эрх танд алга')
          : res.status === 503
            ? t('Түүхийн сан түр ажиллахгүй байна. Хэсэг хугацааны дараа дахин оролдоно уу')
            : t('Мессеж ачаалж чадсангүй (HTTP {0})', String(res.status)),
    );
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new MessagesError(t('Хариуны хэлбэр буруу'));
  return parsed.data;
}

const base = (unitId: string): string => `/api/v1/units/${encodeURIComponent(unitId)}/messages`;
const windowOf = (r: Range): Record<string, string> => ({ from: r.from.toISOString(), to: r.to.toISOString() });

export function loadMessages(
  unitId: string,
  range: Range,
  order: Order,
  after: string | null,
  opts: Opts & { limit?: number } = {},
): Promise<MessagePage> {
  const q = new URLSearchParams({ ...windowOf(range), order, limit: String(opts.limit ?? PAGE) });
  if (after) q.set('after', after);
  return getJson(`${base(unitId)}?${q.toString()}`, Page, opts);
}

export const loadParams = (unitId: string, range: Range, opts: Opts = {}): Promise<z.infer<typeof Params>> =>
  getJson(`${base(unitId)}/params?${new URLSearchParams(windowOf(range)).toString()}`, Params, opts);

const Series = z.object({
  data: z.array(z.object({ time: z.string(), min: z.number(), max: z.number(), last: z.number() })),
});
export interface SeriesPoint {
  t: number;
  min: number;
  max: number;
  last: number;
}

/** Нэг тоон параметрийн график (хэсэг бүрийн бага, их, сүүлийн утга). */
export async function loadSeries(
  unitId: string,
  range: Range,
  name: string,
  opts: Opts & { points?: number } = {},
): Promise<SeriesPoint[]> {
  const q = new URLSearchParams({ ...windowOf(range), name, points: String(opts.points ?? 500) });
  const s = await getJson(`${base(unitId)}/series?${q.toString()}`, Series, opts);
  return s.data.map((d) => ({ t: Date.parse(d.time), min: d.min, max: d.max, last: d.last }));
}

/** Бутархайн хөвөгч таслалын сүүлийг (3.8810000000000002) цэвэрлэнэ; бүхэл тоо (IMEI гэх мэт) яг хэвээр. */
export const formatParam = (v: number | string): string =>
  typeof v !== 'number' ? v : Number.isInteger(v) ? String(v) : String(+v.toPrecision(12));

/** Хэрэглэгчийн цагийн бүсээр, Excel таних хэлбэр. */
export const localTime = (iso: string): string => dateTime(Date.parse(iso), userZone());

/** RFC 4180 + CSV injection: төхөөрөмжөөс ирсэн текст Excel-д томьёо болж ажиллахгүй. */
export function csvCell(v: string | number | boolean | null): string {
  if (v === null) return '';
  if (typeof v !== 'string') return String(v);
  const safe = /^[=+\-@\t\r]/.test(v) && !/^[+-]?\d+(\.\d+)?$/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const head = (): string[] => [
  t('Цаг#мөч'),
  t('Цаг (UTC)'),
  t('Хүлээн авсан (UTC)'),
  t('Өргөрөг'),
  t('Уртраг'),
  t('Өндөр, м'),
  t('Хурд, {0}', speedUnit()),
  t('Чиглэл, °'),
  t('Хиймэл дагуул'),
  'HDOP',
  t('Хүчинтэй'),
  t('Чанар'),
  t('Асаалт'),
  t('Нөхөж ирсэн'),
  t('Сүлжээтэй'),
  t('Оператор'),
  t('Сүлжээний төрөл'),
  t('Дохио, %'),
  t('Протокол'),
];

export const csvHeader = (params: readonly string[]): string => `${[...head(), ...params].map(csvCell).join(',')}\r\n`;

export function csvRow(m: Message, params: readonly string[]): string {
  const p = m.position;
  const cells = [
    localTime(m.device_time),
    m.device_time,
    m.server_time,
    p?.lat ?? null,
    p?.lon ?? null,
    p?.altitude_m ?? null,
    typeof p?.speed_kmh === 'number' ? Number(distance(p.speed_kmh).toFixed(2)) : null,
    p?.course_deg ?? null,
    p?.satellites ?? null,
    p?.hdop ?? null,
    p ? Number(p.valid) : null,
    m.quality,
    m.ignition === null ? null : Number(m.ignition),
    Number(m.late),
    m.network.registered === null ? null : Number(m.network.registered),
    operatorName(m.network.operator),
    m.network.generation?.toUpperCase() ?? null,
    m.network.signal_percent,
    m.protocol,
    ...params.map((k) => {
      const v = Object.hasOwn(m.params, k) ? m.params[k] : undefined;
      return v === undefined ? null : typeof v === 'number' ? formatParam(v) : v;
    }),
  ];
  return `${cells.map(csvCell).join(',')}\r\n`;
}

export interface ExportResult {
  /** BOM-той UTF-8 — Excel кириллийг зөв нээнэ. */
  parts: string[];
  rows: number;
  /** EXPORT_MAX_ROWS-д хүрсэн. */
  rowsTruncated: boolean;
  /** 500-аас олон нэр — үлдсэн параметрийн багана ороогүй. */
  paramsTruncated: boolean;
}

/** Хугацааны бүх мессеж, хуучнаас шинэ рүү. Хуудас бүрийг шууд текст болгоно (бүх объектыг санах ойд барихгүй). */
export async function exportCsv(
  unitId: string,
  range: Range,
  opts: Opts & { onProgress?: (rows: number) => void; maxRows?: number } = {},
): Promise<ExportResult> {
  // Хэн, юу татсан нь үйлдлийн бүртгэлд: бүртгэж чадахгүй бол татахгүй.
  await getJson(`${base(unitId)}/exports`, z.null(), opts, windowOf(range));
  const names = await loadParams(unitId, range, opts);
  const params = names.data.map((p) => p.name);
  const parts = [`\uFEFF${csvHeader(params)}`];
  const max = opts.maxRows ?? EXPORT_MAX_ROWS;
  let rows = 0;
  let cursor: string | null = null;
  do {
    const page: MessagePage = await loadMessages(unitId, range, 'asc', cursor, {
      ...opts,
      limit: Math.min(EXPORT_PAGE, max - rows),
    });
    parts.push(page.data.map((m) => csvRow(m, params)).join(''));
    rows += page.data.length;
    cursor = page.next_cursor;
    opts.onProgress?.(rows);
  } while (cursor !== null && rows < max);
  return { parts, rows, rowsTruncated: cursor !== null, paramsTruncated: names.truncated };
}

/** Windows-д хориотой тэмдэгтгүй файлын нэр. */
export function csvName(unit: string, r: Range): string {
  const day = (d: Date): string => localTime(d.toISOString()).slice(0, 16).replace(' ', '_').replace(':', '');
  // eslint-disable-next-line no-control-regex -- удирдах тэмдэгт файлын нэрэнд хориотой
  const name = unit.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim() || 'mashin';
  return `${name}_${day(r.from)}_${day(r.to)}.csv`;
}

/** `datetime-local` талбарын утга ↔ хугацаа. Алдаа бол хэрэглэгчид харуулах текст. */
export const toLocalInput = (d: Date): string => localTime(d.toISOString()).slice(0, 16).replace(' ', 'T');
export function parseRange(from: string, to: string, tz = userZone()): Range | string {
  const r = { from: new Date(inputMs(from, tz)), to: new Date(inputMs(to, tz)) };
  if (Number.isNaN(r.from.getTime()) || Number.isNaN(r.to.getTime())) return t('Эхлэх, дуусах хугацаагаа оруулна уу');
  if (r.from >= r.to) return t('Дуусах хугацаа эхлэхээс хойш байх ёстой');
  if (r.to.getTime() - r.from.getTime() > MAX_RANGE_MS) return t('Нэг удаад 31 хүртэл хоног');
  return r;
}

/** «pwr, io_2» → аль нэгийг нь агуулсан нэрс. Хоосон бол бүгд. */
export function filterParams(params: Message['params'], filter: string): [string, number | string][] {
  const want = filter
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean);
  const all = Object.entries(params).sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
  return want.length === 0 ? all : all.filter(([k]) => want.some((w) => k.toLowerCase().includes(w)));
}
