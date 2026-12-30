// Маршрут (M07, `/v1/routes`). Эрх `orders.manage`; зөвхөн харагдах машинуудынх.
import { t } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { STATUSES } from '@/orders/orders-api';

const Point = z.object({ lat: z.number(), lon: z.number() });
export type Point = z.infer<typeof Point>;
const Start = z.object({ name: z.string(), location: Point });
export type Start = z.infer<typeof Start>;
const Plan = z.object({
  distance_m: z.number(),
  drive_s: z.number(),
  end_at: z.string(),
  path: z.array(z.tuple([z.number(), z.number()])).nullable(),
});
export type Plan = z.infer<typeof Plan>;
const PlanError = z.enum(['unavailable', 'no_route']).nullable();
export type PlanError = z.infer<typeof PlanError>;
const StopPlan = z.object({
  leg_m: z.number(),
  leg_s: z.number(),
  arrive_at: z.string(),
  leave_at: z.string(),
  late: z.boolean(),
});
export type StopPlan = z.infer<typeof StopPlan>;
const Window = z.object({ from: z.string().nullable(), to: z.string().nullable() });
export type Window = z.infer<typeof Window>;
const Action = z.enum(['pickup', 'dropoff']);
export type Action = z.infer<typeof Action>;
const StopOrder = z.object({
  order_id: z.string(),
  action: Action,
  number: z.number(),
  status: z.enum(STATUSES),
  customer: z.string().nullable(),
  goods: z.string().nullable(),
  weight_kg: z.number().nullable(),
  volume_m3: z.number().nullable(),
});
export type StopOrder = z.infer<typeof StopOrder>;
const Visit = z.object({ at: z.string(), source: z.enum(['gps', 'user']) }).nullable();
const Range = z.object({ from: z.string(), to: z.string() }).nullable();
export type Range = z.infer<typeof Range>;
const Stop = z.object({
  id: z.string(),
  name: z.string().nullable(),
  address: z.string(),
  location: Point,
  service_min: z.number(),
  window: Window,
  plan: StopPlan.nullable(),
  arrived: Visit,
  departed: Visit,
  out_of_order: z.boolean(),
  eta: z.object({ arrive_at: z.string(), range: Range, late: z.boolean() }).nullable(),
  orders: z.array(StopOrder),
});
export type RouteStop = z.infer<typeof Stop>;
const Route = z.object({
  id: z.string(),
  unit: z.object({ id: z.string(), name: z.string() }),
  date: z.string(),
  status: z.enum(['planned', 'in_progress', 'done']),
  start_at: z.string(),
  start: Start.nullable(),
  return_to_start: z.boolean(),
  note: z.string().nullable(),
  version: z.number(),
  plan: Plan.nullable(),
  plan_error: PlanError,
  started_at: z.string().nullable(),
  finished_at: z.string().nullable(),
  eta: z
    .object({
      computed_at: z.string().nullable(),
      stale: z.boolean(),
      error: z.enum(['position', 'unavailable', 'no_route']).nullable(),
      end_at: z.string().nullable(),
      end_range: Range,
    })
    .nullable(),
  stops: z.array(Stop),
});
export type Route = z.infer<typeof Route>;
const Page = z.object({ data: z.array(Route), next_cursor: z.string().nullable() });
const Preview = z.object({
  plan: Plan.nullable(),
  plan_error: PlanError,
  stops: z.array(z.object({ window: Window, plan: StopPlan.nullable() })),
});
export type Preview = z.infer<typeof Preview>;

export interface PreviewInput {
  route_id?: string;
  /** Машины өөрийнх нь хурдаар тооцно. */
  unit_id?: string;
  start_at: string;
  start: Start | null;
  return_to_start: boolean;
  stops: { id?: string; service_min: number; orders: { order_id: string; action: Action }[] }[];
}
export type RouteInput = Omit<PreviewInput, 'route_id' | 'unit_id'> & {
  unit_id: string;
  note: string | null;
  version?: number;
};

export const ROUTE_STATUS: Record<Route['status'], string> = {
  planned: t('Төлөвлөсөн'),
  in_progress: t('Явж байна'),
  done: t('Дууссан'),
};
export const PLAN_ERROR = {
  unavailable: t('Замын үйлчилгээ хариу өгсөнгүй. Маршрут хадгалагдсан, цагийг дараа дахин тооцоорой.'),
  no_route: t('Зарим цэгийг замаар холбож чадсангүй. Байршил нь замаас хол эсэхийг шалгана уу.'),
} as const;

/** Нэг өдрийн бүх маршрут (хуудсаар; хамгаалалтаар 1000 хүртэл). */
export async function listRoutes(date: string, fetchFn: typeof fetch = fetch): Promise<Route[]> {
  const out: Route[] = [];
  let after: string | null = null;
  for (let i = 0; i < 10; i += 1) {
    const q: string = after ? `&after=${encodeURIComponent(after)}` : '';
    const page = parse(Page, await call(`routes?date=${encodeURIComponent(date)}&limit=100${q}`, {}, fetchFn));
    out.push(...page.data);
    after = page.next_cursor;
    if (!after) break;
  }
  return out;
}
const path = (id: string): string => `routes/${encodeURIComponent(id)}`;
export async function previewRoute(b: PreviewInput, fetchFn: typeof fetch = fetch): Promise<Preview> {
  return parse(Preview, await call('routes/preview', json('POST', b), fetchFn));
}
/** `id` байвал солино, үгүй бол үүсгэнэ. Зам тооцох хугацаа орно. */
export async function saveRoute(id: string | null, b: RouteInput, fetchFn: typeof fetch = fetch): Promise<Route> {
  const [to, method] = id ? ([path(id), 'PUT'] as const) : (['routes', 'POST'] as const);
  return parse(Route, await call(to, json(method, b), fetchFn, 20_000));
}
export async function deleteRoute(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(path(id), { method: 'DELETE' }, fetchFn);
}
export async function getRoute(id: string, fetchFn: typeof fetch = fetch): Promise<Route> {
  return parse(Route, await call(path(id), {}, fetchFn));
}
export async function startRoute(id: string, fetchFn: typeof fetch = fetch): Promise<Route> {
  return parse(Route, await call(`${path(id)}/start`, json('POST', {}), fetchFn));
}
/** Ирсэн, явсныг гараар; `null` — арилгана. */
export async function setVisit(
  id: string,
  stopId: string,
  b: { arrived_at: string | null; departed_at: string | null },
  fetchFn: typeof fetch = fetch,
): Promise<Route> {
  return parse(Route, await call(`${path(id)}/stops/${encodeURIComponent(stopId)}/visit`, json('PUT', b), fetchFn));
}
export async function replanRoute(id: string, fetchFn: typeof fetch = fetch): Promise<Route> {
  return parse(Route, await call(`${path(id)}/plan`, json('POST', {}), fetchFn, 20_000));
}
