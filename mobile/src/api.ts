// Аппын API дуудлага. Вэбд `/m/api/*` (BFF): token хөтчид байхгүй, cookie автоматаар явна.
import { z } from 'zod';
import { capabilities, type PushDevice } from './capabilities';
import { language, t } from '@/i18n/t';
import { setOutdated } from './outdated';
import { APP_VERSION } from './version';

// CSP-д `unsafe-eval` байхгүй: zod-ийн JIT-ийг унтраана.
z.config({ jitless: true });

const TIMEOUT_MS = 15_000;

export type FailureKind = 'signed_out' | 'offline' | 'blocked' | 'gone' | 'rejected' | 'server' | 'outdated';
export class ApiError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    /** Серверийн `code`: дэлгэц ялгаж хариулна. */
    readonly code: string | null = null,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export const errorText = (err: unknown): string =>
  err instanceof ApiError ? err.message : t('Алдаа гарлаа. Дахин оролдоно уу');

const Problem = z.union([
  z.object({ detail: z.string() }).transform((x) => x.detail),
  z.object({ error: z.object({ message: z.string() }) }).transform((x) => x.error.message),
]);

const Code = z.object({ code: z.string() });

export function failureOf(status: number, body: unknown): ApiError {
  const parsed = Problem.safeParse(body);
  const detail = parsed.success ? parsed.data.slice(0, 300) : null;
  if (status === 401) return new ApiError('signed_out', t('Дахин нэвтэрнэ үү'));
  if (status === 402 || status === 403)
    return new ApiError('blocked', t('Аппын эрх хаалттай байна. Диспетчертээ хандана уу'));
  if (status === 410)
    return new ApiError('gone', detail ?? t('Холбоос хүчингүй болсон. Диспетчерээсээ шинийг аваарай'));
  // «Татгалзсан» биш: дараалалд байгаа үйлдэл шинэчилсний дараа илгээгдэнэ.
  if (status === 426) return new ApiError('outdated', t('Аппаа шинэчилнэ үү'));
  // 408, 429: түр зуурынх. Дараалалд байгаа үйлдлийг «татгалзсан» гэж тооцохгүй.
  if (status >= 500 || status === 408 || status === 429)
    return new ApiError('server', t('Сервер түр ажиллахгүй байна. Хэсэг хүлээгээд дахин оролдоно уу'));
  return new ApiError('rejected', detail ?? t('Хүсэлтийг хүлээж авсангүй'), Code.safeParse(body).data?.code ?? null);
}

const UPLOAD_TIMEOUT_MS = 60_000;
const init = (body: unknown, name?: string): RequestInit => {
  // Алдааны тайлбарыг сервер энэ хэлээр бичнэ (ADR-0033). Заагаагүй бол хөтөч өөрийнхөө хэлийг илгээдэг.
  const common = { 'accept-language': language, 'x-app-version': String(APP_VERSION) };
  if (body === undefined) return { method: 'GET', headers: common, signal: AbortSignal.timeout(TIMEOUT_MS) };
  if (body instanceof Blob)
    return {
      method: 'PUT',
      headers: {
        ...common,
        'content-type': body.type,
        ...(name === undefined ? {} : { 'x-file-name': encodeURIComponent(name) }),
      },
      body,
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    };
  return {
    method: 'POST',
    headers: { ...common, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  };
};

/** `body`: байхгүй — GET, файл — PUT (`name` — баримтын нэр), бусад — POST. */
export async function call<T extends z.ZodType>(
  schema: T,
  path: string,
  body?: unknown,
  base = capabilities.apiBase,
  name?: string,
): Promise<z.infer<T>> {
  let res: Response;
  let data: unknown;
  try {
    res = await fetch(`${base}/${path}`, init(body, name));
    const text = await res.text();
    data = text === '' ? null : safeJson(text);
  } catch {
    setOutdated(false);
    throw new ApiError('offline', t('Сүлжээ алга. Холболтоо шалгаад дахин оролдоно уу'));
  }
  if (res.ok || res.status === 426) setOutdated(!res.ok);
  if (!res.ok) throw failureOf(res.status, data);
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new ApiError('server', t('Серверийн хариу ойлгомжгүй байна. Аппаа шинэчилнэ үү'));
  return parsed.data;
}
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const Profile = z.object({
  id: z.string(),
  name: z.string(),
  login: z.string(),
  organization: z.string(),
  timezone: z.string(),
  unit: z.object({ id: z.string(), name: z.string(), plate_number: z.string().nullable() }).nullable(),
  /** Хадгалсан хуучин хуулбар, хуучин серверт байхгүй. */
  can_choose_unit: z.boolean().default(false),
  consent: z.object({ version: z.string(), accepted_at: z.string().nullable() }),
});
export type Profile = z.infer<typeof Profile>;
const Invite = z.object({ name: z.string(), organization: z.string(), login: z.string() });
export type Invite = z.infer<typeof Invite>;

export const getProfile = (): Promise<Profile> => call(Profile, 'my/profile');
export const giveConsent = (version: string): Promise<null> => call(z.null(), 'my/consent', { version });
const MyUnit = z.object({
  id: z.string(),
  name: z.string(),
  plate_number: z.string().nullable(),
  current: z.boolean(),
  occupied: z.boolean(),
});
export type MyUnit = z.infer<typeof MyUnit>;
export const listUnits = async (): Promise<MyUnit[]> =>
  (await call(z.object({ data: z.array(MyUnit) }), 'my/units')).data;
export const takeUnit = (unit_id: string, take_over: boolean): Promise<null> =>
  call(z.null(), 'my/unit', { unit_id, take_over });
export const leaveUnit = (): Promise<null> => call(z.null(), 'my/unit/leave', {});
export const autoTakeUnit = (): Promise<{ assigned: boolean }> =>
  call(z.object({ assigned: z.boolean() }), 'my/unit/auto', {});
export const checkInvite = (token: string): Promise<Invite> => call(Invite, 'driver-activation/check', { token });
export const activate = (token: string, pin: string): Promise<{ login: string }> =>
  call(z.object({ login: z.string() }), 'driver-activation', { token, pin });

const Time = z.string().nullable();
const MyOrder = z.object({
  id: z.string(),
  number: z.number(),
  action: z.enum(['pickup', 'dropoff']),
  status: z.enum(['new', 'assigned', 'accepted', 'in_progress', 'delivered', 'failed', 'cancelled']),
  review: z.boolean(),
  customer: z.string().nullable(),
  phone: z.string().nullable(),
  goods: z.string().nullable(),
  weight_kg: z.number().nullable(),
  volume_m3: z.number().nullable(),
  note: z.string().nullable(),
  from: Time,
  to: Time,
});
export type MyOrder = z.infer<typeof MyOrder>;
const MyStop = z.object({
  id: z.string(),
  name: z.string().nullable(),
  address: z.string(),
  location: z.object({ lat: z.number(), lon: z.number() }),
  plan_arrive_at: Time,
  eta_arrive_at: Time,
  arrived_at: Time,
  departed_at: Time,
  orders: z.array(MyOrder),
});
export type MyStop = z.infer<typeof MyStop>;
const MyRoute = z.object({
  id: z.string(),
  date: z.string(),
  day: z.number(),
  start_at: z.string(),
  started_at: Time,
  start_name: z.string().nullable(),
  return_to_start: z.boolean(),
  note: z.string().nullable(),
  stops: z.array(MyStop),
});
export type MyRoute = z.infer<typeof MyRoute>;
export const MyRoutes = z.array(MyRoute);
export const getRoutes = async (): Promise<MyRoute[]> => (await call(z.object({ data: MyRoutes }), 'my/routes')).data;

const ActionResult = z.object({ result: z.enum(['applied', 'skipped', 'review']), problem: z.string().nullable() });
export type ActionResult = z.infer<typeof ActionResult>;
export const sendAction = (body: object): Promise<ActionResult> => call(ActionResult, 'my/actions', body);
export const putFile = (order: string, file: string, image: Blob): Promise<null> =>
  call(z.null(), `my/orders/${encodeURIComponent(order)}/files/${encodeURIComponent(file)}`, image);

/** Утсанд хадгалсан хуучин мессеж, өмнөх хувилбарын сервер энэ талбаргүй. */
export const ChatFile = z.object({ name: z.string(), size: z.number() }).nullable().default(null);
export type ChatFile = z.infer<typeof ChatFile>;
const ChatMessage = z.object({
  /** Яриа дотроо 1-ээс алгасалгүй өснө. */
  seq: z.number(),
  id: z.string(),
  sender: z.enum(['driver', 'staff']),
  author: z.string().nullable(),
  body: z.string().nullable(),
  photo: z.boolean(),
  file: ChatFile,
  order: z.object({ id: z.string(), number: z.number() }).nullable(),
  written_at: z.string(),
  received_at: z.string(),
});
export type ChatMessage = z.infer<typeof ChatMessage>;
export const ChatMessages = z.array(ChatMessage);
/** Тал бүрийн уншсан хязгаар. */
export const ChatRead = z.object({ driver: z.number(), staff: z.number() });
export type ChatRead = z.infer<typeof ChatRead>;
const ChatPage = z.object({ data: ChatMessages, more: z.boolean(), read: ChatRead, unread: z.number() });
export const listMessages = (range: { before?: number; after?: number }): Promise<z.infer<typeof ChatPage>> => {
  const q = new URLSearchParams(Object.entries(range).map(([k, v]) => [k, String(v)]));
  return call(ChatPage, `my/messages?${q.toString()}`);
};
export interface NewMessage {
  id: string;
  order_id: string | null;
  written_at: string;
  sent_at: string;
}
export const sendText = ({ order_id, ...m }: NewMessage & { body: string }): Promise<ChatMessage> =>
  call(ChatMessage, 'my/messages', { ...m, ...(order_id ? { order_id } : {}) });
/** `name` — зургаас бусад файлын нэр. */
export const sendFile = ({ id, order_id, ...m }: NewMessage, file: Blob, name?: string): Promise<ChatMessage> => {
  const q = new URLSearchParams({ ...m, ...(order_id ? { order_id } : {}) });
  return call(ChatMessage, `my/messages/${encodeURIComponent(id)}?${q.toString()}`, file, undefined, name);
};
export const readMessages = (seq: number): Promise<null> => call(z.null(), 'my/messages/read', { seq });
export const chatPhotoUrl = (id: string): string =>
  `${capabilities.apiBase}/my/messages/${encodeURIComponent(id)}/photo`;
export const chatFileUrl = (id: string): string => `${capabilities.apiBase}/my/messages/${encodeURIComponent(id)}/file`;
export const getRealtimeToken = (): Promise<{ url: string; token: string }> =>
  call(z.object({ url: z.string(), token: z.string() }), 'my/realtime/token', {});
/** `null` — сервер дээр мэдэгдэл тохируулаагүй. */
export const getPushKey = async (): Promise<string | null> =>
  (await call(z.object({ public_key: z.string().nullable() }), 'my/push')).public_key;
export const addPushDevice = (d: PushDevice): Promise<null> => call(z.null(), 'my/push/devices', d);
