// Маршрутын явцын тооцоо: аль цэг дууссан, одоо аль нь, юу хийх вэ.
import type { MyOrder, MyRoute, MyStop } from './api';
import { isOpen } from './queue';

/** Ачих цэг — явсны дараа, эсвэл захиалга нь дууссан бол; буулгах цэг — бүх захиалга нь дууссан бол. */
export const stopDone = (s: MyStop): boolean =>
  s.orders.every((o) => !isOpen(o.status) || (o.action === 'pickup' && s.departed_at !== null));
export const currentStop = (r: MyRoute): MyStop | null =>
  r.started_at ? (r.stops.find((s) => !stopDone(s)) ?? null) : null;
export const onlyPickup = (s: MyStop): boolean => !s.orders.some((o) => o.action === 'dropoff' && isOpen(o.status));

/** Маршрутын хэмжээний дараагийн алхам. */
export function routeStep(r: MyRoute): 'accept' | 'start' | null {
  const orders = r.stops.flatMap((s) => s.orders);
  if (orders.some((o) => o.status === 'assigned') && !r.started_at) return 'accept';
  return orders.some((o) => o.status === 'accepted' || o.status === 'assigned') ? 'start' : null;
}
/** Цэгийн нэр, эсвэл ганц хүлээн авагчийн нэр; хоёулаа үгүй бол хаяг. */
export function stopTitle(s: MyStop): string {
  const names = new Set(s.orders.map((o) => (o.action === 'dropoff' ? o.customer : null)));
  const [only] = names;
  return s.name ?? (names.size === 1 && only ? only : s.address);
}
export function summary(s: MyStop): string {
  const goods = s.orders.map((o) => o.goods).filter((g): g is string => g !== null);
  const kind = onlyPickup(s) && s.orders.some((o) => o.action === 'pickup') ? 'Ачилт' : 'Хүргэлт';
  const [first] = goods;
  return [kind, s.orders.length > 1 ? `${s.orders.length} захиалга` : first].filter(Boolean).join(' · ');
}
export const STATUS: Record<MyOrder['status'], string> = {
  new: 'Хасагдсан',
  assigned: 'Шинэ',
  accepted: 'Хүлээн авсан',
  in_progress: 'Замдаа',
  delivered: 'Хүргэсэн',
  failed: 'Амжилтгүй',
  cancelled: 'Цуцалсан',
};
export const REASONS = {
  absent: 'Хүлээн авах хүн байгаагүй',
  refused: 'Авахаас татгалзсан',
  address: 'Хаяг олдоогүй',
  damaged: 'Бараа гэмтсэн',
  no_time: 'Амжаагүй',
  other: 'Бусад',
} as const;
export type Reason = keyof typeof REASONS;
