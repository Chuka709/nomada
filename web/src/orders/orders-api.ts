// Захиалга (M07, `/v1/orders`). Эрх `orders.manage`. Алдааны хэлбэр геозонтой ижил.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

export const STATUSES = ['new', 'assigned', 'accepted', 'in_progress', 'delivered', 'failed', 'cancelled'] as const;
export type OrderStatus = (typeof STATUSES)[number];
export const OPEN: readonly OrderStatus[] = ['new', 'assigned', 'accepted', 'in_progress'];
export const STATUS_LABEL: Record<OrderStatus, string> = {
  new: t('Шинэ#захиалга'),
  assigned: t('Оноосон'),
  accepted: t('Жолооч авсан'),
  in_progress: t('Замдаа'),
  delivered: t('Хүргэсэн'),
  failed: t('Амжилтгүй'),
  cancelled: t('Цуцалсан'),
};
export const REASON_LABEL = {
  absent: t('Хүлээн авах хүн байгаагүй'),
  refused: t('Авахаас татгалзсан'),
  address: t('Хаяг олдоогүй'),
  damaged: t('Бараа гэмтсэн'),
  no_time: t('Амжаагүй'),
  other: t('Бусад'),
} as const;
export type FailReason = keyof typeof REASON_LABEL;

const Location = z.object({ lat: z.number(), lon: z.number() });
export type Location = z.infer<typeof Location>;
const Stop = z.object({
  place_id: z.string().nullable(),
  name: z.string().nullable(),
  address: z.string(),
  location: Location.nullable(),
  from: z.string().nullable(),
  to: z.string().nullable(),
});
export type Stop = z.infer<typeof Stop>;
export const Order = z.object({
  id: z.string(),
  number: z.number(),
  external_id: z.string().nullable(),
  status: z.enum(STATUSES),
  status_at: z.string(),
  attempt: z.number(),
  customer: z.string().nullable(),
  phone: z.string().nullable(),
  goods: z.string().nullable(),
  weight_kg: z.number().nullable(),
  volume_m3: z.number().nullable(),
  note: z.string().nullable(),
  pickup: Stop.nullable(),
  dropoff: Stop,
  route: z.object({ id: z.string(), date: z.string(), unit_id: z.string(), unit_name: z.string() }).nullable(),
  created_at: z.string(),
});
export type Order = z.infer<typeof Order>;
const OrderEvent = z.object({
  id: z.number(),
  kind: z.enum(['created', 'edited', 'status']),
  to_status: z.enum(STATUSES).nullable(),
  attempt: z.number(),
  reason: z.string().nullable(),
  note: z.string().nullable(),
  changes: z.record(z.string(), z.unknown()).nullable(),
  source: z.string(),
  actor: z.string().nullable(),
  occurred_at: z.string(),
});
export type OrderEvent = z.infer<typeof OrderEvent>;
export const MAX_PROOF_PHOTOS = 5;
const Proof = z.object({
  id: z.string(),
  version: z.number(),
  /** Залруулсан, эсвэл дахин нээсэн захиалгын өмнөх баталгаанд false. */
  current: z.boolean(),
  attempt: z.number(),
  recipient: z.string().nullable(),
  note: z.string().nullable(),
  reason: z.string().nullable(),
  photos: z.array(z.string()),
  signature: z.string().nullable(),
  location: Location.extend({ source: z.enum(['device', 'unit']) }).nullable(),
  distance_m: z.number().nullable(),
  far: z.boolean(),
  actor: z.string().nullable(),
  delivered_at: z.string(),
  recorded_at: z.string(),
});
export type Proof = z.infer<typeof Proof>;
export interface ProofInput {
  recipient: string | null;
  note: string | null;
  photos: string[];
  signature: string | null;
}
const Detail = Order.extend({ events: z.array(OrderEvent), proofs: z.array(Proof) });
export type OrderDetail = z.infer<typeof Detail>;
const Page = z.object({ data: z.array(Order), next_cursor: z.string().nullable(), timezone: z.string() });
export type OrderPage = z.infer<typeof Page>;
const Summary = z.object({ counts: z.record(z.string(), z.number()), missing_location: z.number() });
export type Summary = z.infer<typeof Summary>;

export interface StopInput {
  place_id?: string;
  address?: string;
  location?: Location | null;
  /** Өгөөгүй бол бүртгэлтэй утга хэвээр. */
  from?: string | null;
  to?: string | null;
}
export interface OrderInput {
  external_id: string | null;
  customer: string | null;
  phone: string | null;
  goods: string | null;
  weight_kg: number | null;
  volume_m3: number | null;
  note: string | null;
  pickup: StopInput | null;
  dropoff: StopInput;
}
export interface StatusChange {
  status: OrderStatus;
  reason?: FailReason;
  note?: string;
  action_id: string;
  /** Өгөөгүй бол одоо. */
  occurred_at?: string;
  proof?: ProofInput;
}
export interface OrderFilter {
  status: readonly OrderStatus[] | null;
  q: string;
  missing: boolean;
}

export async function listOrders(
  f: OrderFilter,
  after: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<OrderPage> {
  const q = new URLSearchParams({ limit: '100' });
  if (f.status) q.set('status', f.status.join(','));
  if (f.q.trim() !== '') q.set('q', f.q.trim());
  if (f.missing) q.set('missing_location', 'true');
  if (after) q.set('after', after);
  return parse(Page, await call(`orders?${q.toString()}`, {}, fetchFn));
}
export async function ordersSummary(fetchFn: typeof fetch = fetch): Promise<Summary> {
  return parse(Summary, await call('orders/summary', {}, fetchFn));
}
const path = (id: string): string => `orders/${encodeURIComponent(id)}`;
export async function getOrder(id: string, fetchFn: typeof fetch = fetch): Promise<OrderDetail> {
  return parse(Detail, await call(path(id), {}, fetchFn));
}
export async function createOrder(b: OrderInput, fetchFn: typeof fetch = fetch): Promise<Order> {
  return parse(Order, await call('orders', json('POST', b), fetchFn));
}
export async function updateOrder(id: string, b: Partial<OrderInput>, fetchFn: typeof fetch = fetch): Promise<Order> {
  return parse(Order, await call(path(id), json('PATCH', b), fetchFn));
}
export async function setOrderStatus(id: string, b: StatusChange, fetchFn: typeof fetch = fetch): Promise<Order> {
  return parse(Order, await call(`${path(id)}/status`, json('POST', b), fetchFn));
}
const UPLOAD_TIMEOUT_MS = 60_000;
export const orderFileUrl = (order: string, file: string): string =>
  `/api/v1/${path(order)}/files/${encodeURIComponent(file)}`;
/** Зураг эсвэл гарын үсэг. Баталгаанд хавсаргаагүй бол сервер 7 хоногийн дараа устгана. */
export async function addOrderFile(order: string, image: Blob, fetchFn: typeof fetch = fetch): Promise<string> {
  const init = { method: 'POST', headers: { 'content-type': image.type }, body: image };
  return parse(z.object({ id: z.string() }), await call(`${path(order)}/files`, init, fetchFn, UPLOAD_TIMEOUT_MS)).id;
}
/** Хүргэсэн захиалгад баталгаа нэмэх, залруулах (шинэ хувилбар). */
export async function addProof(
  order: string,
  b: ProofInput & { reason?: string; action_id: string },
  fetchFn: typeof fetch = fetch,
): Promise<Proof> {
  return parse(Proof, await call(`${path(order)}/proofs`, json('POST', b), fetchFn));
}

/** Сүлжээгүй хийгээд захиалгын одоогийн төлөвтэй зөрсөн, диспетчерийн шийдвэр хүлээж буй үйлдэл (ADR-0022 §5). */
const DriverAction = z.object({
  id: z.string(),
  kind: z.enum(['deliver', 'fail']),
  problem: z.string().nullable(),
  driver: z.object({ id: z.string(), name: z.string() }).nullable(),
  order: z.object({
    id: z.string(),
    number: z.number(),
    address: z.string(),
    status: z.enum(STATUSES),
    status_at: z.string(),
  }),
  recipient: z.string().nullable(),
  reason: z.string().nullable(),
  note: z.string().nullable(),
  photos: z.array(z.string()),
  signature: z.string().nullable(),
  occurred_at: z.string(),
  recorded_at: z.string(),
});
export type DriverAction = z.infer<typeof DriverAction>;
export async function listDriverActions(fetchFn: typeof fetch = fetch): Promise<DriverAction[]> {
  return parse(z.object({ data: z.array(DriverAction) }), await call('driver-actions', {}, fetchFn)).data;
}
export async function resolveDriverAction(
  id: string,
  resolution: 'applied' | 'dismissed',
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  await call(`driver-actions/${encodeURIComponent(id)}/resolve`, json('POST', { resolution }), fetchFn);
}

const Results = z.object({ data: z.array(z.object({ result: z.enum(['created', 'updated', 'unchanged']) })) });
export type RowResult = 'created' | 'updated' | 'unchanged';
/** Файлаас: `validateOnly` бол юу ч бичихгүй. Буруу мөр байвал `BatchRejected`. */
export async function sendOrders(
  items: Partial<OrderInput>[],
  validateOnly: boolean,
  fetchFn: typeof fetch = fetch,
): Promise<RowResult[]> {
  const body = await call('orders/batch', json('POST', { items, validate_only: validateOnly }), fetchFn, 60_000);
  return parse(Results, body).data.map((d) => d.result);
}
