// Засаж буй маршрут: захиалга нэмэх, хасах, цэгийн дараалал. Сүлжээ, DOM-гүй.
import { t } from '@/i18n/t';
import { localParts, zonedIso } from '@/orders/order-time';
import type { Order, OrderStatus, Stop } from '@/orders/orders-api';
import { distance, distanceUnit } from '@/ui/units';
import type { Action, Point, PreviewInput, Route, RouteInput, Start } from './routes-api';

export interface DraftOrder {
  order_id: string;
  action: Action;
  number: number;
  status: OrderStatus;
  customer: string | null;
  weight_kg: number | null;
  volume_m3: number | null;
}
export interface DraftStop {
  /** React-ийн түлхүүр; хадгалсан цэгт `id`-тай ижил. */
  key: string;
  id?: string;
  name: string | null;
  address: string;
  location: Point;
  service_min: number;
  orders: DraftOrder[];
}
export interface Draft {
  id: string | null;
  version: number | null;
  unit_id: string;
  date: string;
  time: string;
  start: Start | null;
  return_to_start: boolean;
  note: string;
  stops: DraftStop[];
}

/** Ийм ойр хаягуудыг нэг цэг гэж үзнэ: нэг агуулах, нэг барилга. API 100 м хүртэл зөвшөөрнө. */
const SAME_PLACE_M = 30;
const DEFAULT_SERVICE_MIN = 10;

export function meters(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const x = (b.lon - a.lon) * rad * Math.cos(((a.lat + b.lat) / 2) * rad);
  return Math.hypot(x, (b.lat - a.lat) * rad) * 6_371_000;
}
/** Замд гарсан, дууссан захиалгыг маршрутаас хасахгүй. */
export const isLocked = (o: Pick<DraftOrder, 'status'>): boolean =>
  o.status === 'in_progress' || o.status === 'delivered' || o.status === 'failed';
/** Маршрутад оруулж болох: очих (ба ачих) газар нь тэмдэглэгдсэн. */
export const canRoute = (o: Pick<Order, 'pickup' | 'dropoff'>): boolean =>
  o.dropoff.location !== null && (o.pickup === null || o.pickup.location !== null);

const indexOf = (stops: readonly DraftStop[], orderId: string, action: Action): number =>
  stops.findIndex((s) => s.orders.some((o) => o.order_id === orderId && o.action === action));

/** Ачих цэг бүр өөрийн буулгах цэгээс өмнө байгаа эсэх. */
export const validOrder = (stops: readonly DraftStop[]): boolean =>
  stops.every((s, i) => s.orders.every((o) => o.action === 'dropoff' || i < indexOf(stops, o.order_id, 'dropoff')));

function place(stops: readonly DraftStop[], at: Stop, item: DraftOrder, after: number): DraftStop[] {
  const location = at.location;
  if (!location) return [...stops];
  const same = stops.findIndex(
    (s, i) => i > after && !s.orders.some(isLocked) && meters(s.location, location) <= SAME_PLACE_M,
  );
  if (same >= 0) return stops.map((s, i) => (i === same ? { ...s, orders: [...s.orders, item] } : s));
  return [
    ...stops,
    {
      key: `${item.order_id}:${item.action}`,
      name: at.name,
      address: at.address,
      location,
      service_min: DEFAULT_SERVICE_MIN,
      orders: [item],
    },
  ];
}

/** Нэг газрын захиалгыг байгаа цэгт нь нэгтгэж, үгүй бол эцэст нь нэмнэ. */
export function addOrder(stops: readonly DraftStop[], o: Order): DraftStop[] {
  if (!canRoute(o) || indexOf(stops, o.id, 'dropoff') >= 0) return [...stops];
  const item = (action: Action): DraftOrder => ({
    order_id: o.id,
    action,
    number: o.number,
    status: o.status,
    customer: o.customer,
    weight_kg: o.weight_kg,
    volume_m3: o.volume_m3,
  });
  const loaded = o.pickup ? place(stops, o.pickup, item('pickup'), -1) : stops;
  return place(loaded, o.dropoff, item('dropoff'), indexOf(loaded, o.id, 'pickup'));
}
export const removeOrder = (stops: readonly DraftStop[], orderId: string): DraftStop[] =>
  stops
    .map((s) => ({ ...s, orders: s.orders.filter((o) => o.order_id !== orderId) }))
    .filter((s) => s.orders.length > 0);

/** Цэгийг шинэ байранд нь; ачихаас өмнө буулгах болох бол `null`. */
export function moveStop(stops: readonly DraftStop[], from: number, to: number): DraftStop[] | null {
  const moved = stops[from];
  if (!moved || to < 0 || to >= stops.length || from === to) return null;
  const rest = stops.filter((_, i) => i !== from);
  const next = [...rest.slice(0, to), moved, ...rest.slice(to)];
  return validOrder(next) ? next : null;
}

/** Ачааны нийлбэр: захиалга бүрийг нэг удаа, цуцалсныг оруулахгүй. */
export function load(stops: readonly { orders: readonly DraftOrder[] }[]): {
  count: number;
  weight_kg: number | null;
  volume_m3: number | null;
} {
  const orders = stops.flatMap((s) => s.orders).filter((o) => o.action === 'dropoff' && o.status !== 'cancelled');
  const sum = (k: 'weight_kg' | 'volume_m3'): number | null =>
    orders.some((o) => o[k] !== null) ? orders.reduce((n, o) => n + (o[k] ?? 0), 0) : null;
  return { count: orders.length, weight_kg: sum('weight_kg'), volume_m3: sum('volume_m3') };
}

export function fromRoute(r: Route, tz: string): Draft {
  const { date, time } = localParts(r.start_at, tz);
  return {
    id: r.id,
    version: r.version,
    unit_id: r.unit.id,
    date,
    time,
    start: r.start,
    return_to_start: r.return_to_start,
    note: r.note ?? '',
    stops: r.stops.map((s) => ({ ...s, key: s.id })),
  };
}
function shape(d: Draft, tz: string): Omit<PreviewInput, 'route_id'> {
  return {
    start_at: zonedIso(d.date, d.time, tz),
    start: d.start,
    return_to_start: d.start !== null && d.return_to_start,
    stops: d.stops.map((s) => ({
      ...(s.id ? { id: s.id } : {}),
      service_min: s.service_min,
      orders: s.orders.map(({ order_id, action }) => ({ order_id, action })),
    })),
  };
}
export const toPreview = (d: Draft, tz: string): PreviewInput => ({
  ...(d.id ? { route_id: d.id } : {}),
  ...(d.unit_id ? { unit_id: d.unit_id } : {}),
  ...shape(d, tz),
});
export function toInput(d: Draft, tz: string): RouteInput {
  return {
    ...shape(d, tz),
    unit_id: d.unit_id,
    note: d.note.trim() || null,
    ...(d.version === null ? {} : { version: d.version }),
  };
}

/** «3 ц 20 мин» */
export function duration(seconds: number): string {
  const min = Math.round(seconds / 60);
  const h = Math.floor(min / 60);
  if (h === 0) return t('{0} мин', String(min));
  return min % 60 === 0 ? t('{0} ц', String(h)) : t('{0} ц {1} мин', String(h), String(min % 60));
}
export function km(m: number): string {
  const n = distance(m / 1000);
  const text =
    n < 10
      ? (Math.round(n * 10) / 10).toLocaleString('en-US')
      : Math.round(n).toLocaleString('en-US').replace(/,/g, ' ');
  return `${text} ${distanceUnit()}`;
}
/** Маршрутын өдрөөс өөр өдөр бол огноог нь хамт: олон хоногийн аялал. */
export function clock(iso: string, date: string, tz: string): string {
  const p = localParts(iso, tz);
  return p.date === date ? p.time : `${p.date.slice(5)} ${p.time}`;
}
export const shiftDate = (date: string, days: number): string =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
