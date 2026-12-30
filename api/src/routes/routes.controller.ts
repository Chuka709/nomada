import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Res,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import type { OrderStatus } from '../orders/order-data';
import type { LonLat } from '../routing/polyline';
import { RoutePlanner, RoutePlannerUnavailableError } from '../routing/route-planner';
import {
  type Action,
  CreateBody,
  distanceM,
  etaRange,
  etaStale,
  type LatLon,
  outOfOrder,
  type Plan,
  type PlanInput,
  PreviewBody,
  ReplaceBody,
  SAME_STOP_M,
  schedule,
  sequenceError,
  STOP_RADIUS_M,
  type StopInput,
  stopWindow,
  VisitBody,
  waypoints,
} from './route-plan';

// OpenAPI `listRoutes` … `startRoute` (M07, ADR-0021 2-р PR). Эрх `orders.manage` + машины ACL: харагдахгүй машины
// маршрут 404. Захиалгыг зөвхөн app.assign_order онооно. Зам тооцох (Valhalla) дуудлага transaction-ы гадна:
// эхлээд маршрут хадгалагдаж, тооцоо нь `version` хэвээр бол дараа нь бичигдэнэ.

const DATE = z.iso.date({ error: 'date: YYYY-MM-DD' });
const ListQuery = z.object({
  date: DATE,
  after: z.guid({ error: 'after: буруу cursor' }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const ROUTES_SQL = `SELECT r.id::text AS id, r.unit_id::text AS unit_id, u.name AS unit_name, r.service_date::text AS date,
         r.start_at, r.start_name, ST_Y(r.start_location) AS start_lat, ST_X(r.start_location) AS start_lon,
         r.return_to_start, r.note, r.version, r.plan_version, r.plan_error, r.plan_distance_m, r.plan_drive_s,
         r.plan_end_at, r.started_at, r.finished_at, r.eta_at, r.eta_error, r.eta_end_at, (ST_AsGeoJSON(r.plan_path, 5)::json) -> 'coordinates' AS plan_path
    FROM routes r JOIN units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
   WHERE r.tenant_id = $1 AND r.id IN (SELECT v.route_id FROM app.visible_route_ids($2::uuid) v)
     AND ($3::uuid IS NULL OR r.id = $3)
     AND ($4::date IS NULL OR r.service_date = $4)
     AND ($5::uuid IS NULL OR r.id > $5)
   ORDER BY r.id LIMIT $6`;
const STOPS_SQL = `SELECT id::text AS id, route_id::text AS route_id, name, address, ST_Y(location) AS lat, ST_X(location) AS lon,
         radius_m, service_s, plan_leg_m, plan_leg_s, plan_arrive_at, plan_leave_at,
         arrived_at, arrived_source, departed_at, departed_source, eta_arrive_at
    FROM route_stops WHERE tenant_id = $1 AND route_id = ANY($2::uuid[]) ORDER BY route_id, position`;
// Дахин нээгдээд өөр маршрутад орсон захиалга энд амжилтгүй болсон оролдлогоороо үлдэнэ.
const ITEMS_SQL = `SELECT i.route_id::text AS route_id, i.stop_id::text AS stop_id, i.order_id::text AS order_id, i.action,
         o.route_id IS NOT DISTINCT FROM i.route_id AS current,
         CASE WHEN o.route_id IS NOT DISTINCT FROM i.route_id THEN o.status ELSE 'failed' END AS status,
         o.number::float8 AS number, o.customer, o.phone, o.goods, o.weight_kg, o.volume_m3,
         CASE i.action WHEN 'pickup' THEN o.pickup_from ELSE o.dropoff_from END AS from_at,
         CASE i.action WHEN 'pickup' THEN o.pickup_to ELSE o.dropoff_to END AS to_at
    FROM route_stop_orders i JOIN orders o ON o.tenant_id = i.tenant_id AND o.id = i.order_id
   WHERE i.tenant_id = $1 AND i.route_id = ANY($2::uuid[]) ORDER BY o.number, i.action`;
const LOCK_SQL = `SELECT id::text AS id, unit_id::text AS unit_id, version, started_at FROM routes
   WHERE tenant_id = $1 AND id = $2::uuid AND id IN (SELECT v.route_id FROM app.visible_route_ids($3::uuid) v)
   FOR UPDATE`;
const UNIT_SQL = `SELECT u.name FROM app.visible_unit_ids($1::uuid) v JOIN units u ON u.id = v.unit_id WHERE v.unit_id = $2::uuid`;
// Маршрутад аль хэдийн байгаа ($4) захиалга өөр, харагдахгүй машинд шилжсэн байсан ч түүх нь хэвээр хадгалагдана.
// id-аар эрэмбэлж түгжинэ: зэрэг засаж буй хоёр маршрут бие биенээ хүлээж түгжрэхгүй.
const ORDERS_SQL = `SELECT o.id::text AS id, o.number::float8 AS number, o.status, o.route_id::text AS route_id,
         o.pickup_name, o.pickup_address, ST_Y(o.pickup_location) AS pickup_lat, ST_X(o.pickup_location) AS pickup_lon,
         o.pickup_from, o.pickup_to, pp.radius_m AS pickup_radius,
         o.dropoff_name, o.dropoff_address, ST_Y(o.dropoff_location) AS dropoff_lat, ST_X(o.dropoff_location) AS dropoff_lon,
         o.dropoff_from, o.dropoff_to, dp.radius_m AS dropoff_radius
    FROM orders o
    LEFT JOIN places pp ON pp.tenant_id = o.tenant_id AND pp.id = o.pickup_place_id
    LEFT JOIN places dp ON dp.tenant_id = o.tenant_id AND dp.id = o.dropoff_place_id
   WHERE o.tenant_id = $1 AND o.id = ANY($2::uuid[])
     AND (o.route_id IS NULL OR o.id = ANY($4::uuid[])
          OR o.route_id IN (SELECT v.route_id FROM app.visible_route_ids($3::uuid) v))
   ORDER BY o.id FOR UPDATE OF o`;
const INSERT_SQL = `INSERT INTO routes (tenant_id, unit_id, start_at, service_date, start_name, start_location, return_to_start,
                    note, created_by)
  SELECT t.id, $2::uuid, $3::timestamptz, ($3::timestamptz AT TIME ZONE t.timezone)::date, $4,
         ST_SetSRID(ST_MakePoint($5::float8, $6::float8), 4326), $7, $8, $9::uuid
    FROM tenants t WHERE t.id = $1
  RETURNING id::text AS id, version, service_date::text AS date`;
const UPDATE_SQL = `UPDATE routes r SET unit_id = $2::uuid, start_at = $3::timestamptz,
         service_date = ($3::timestamptz AT TIME ZONE t.timezone)::date, start_name = $4,
         start_location = ST_SetSRID(ST_MakePoint($5::float8, $6::float8), 4326), return_to_start = $7, note = $8,
         version = r.version + 1, eta_claimed_at = NULL
    FROM tenants t WHERE t.id = $1 AND r.tenant_id = $1 AND r.id = $9::uuid
  RETURNING r.id::text AS id, r.version, r.service_date::text AS date`;
const UPSERT_STOPS_SQL = `INSERT INTO route_stops (id, tenant_id, route_id, position, name, address, location, radius_m, service_s)
  SELECT x.id, $1, $2::uuid, x.position, x.name, x.address, ST_SetSRID(ST_MakePoint(x.lon, x.lat), 4326), x.radius_m, x.service_s
    FROM jsonb_to_recordset($3::jsonb)
      AS x(id uuid, position int, name text, address text, lon float8, lat float8, radius_m float8, service_s int)
  ON CONFLICT (id) DO UPDATE SET position = excluded.position, service_s = excluded.service_s,
    radius_m = excluded.radius_m`;
const INSERT_ITEMS_SQL = `INSERT INTO route_stop_orders (tenant_id, route_id, stop_id, order_id, action)
  SELECT $1, $2::uuid, x.stop_id, x.order_id, x.action
    FROM jsonb_to_recordset($3::jsonb) AS x(stop_id uuid, order_id uuid, action text)`;
const ASSIGN_SQL = `SELECT o.id::text AS id, app.assign_order(o.id, $2::uuid, $3::uuid, $4::jsonb) AS result
    FROM unnest($1::uuid[]) AS o(id) ORDER BY o.id`;
const START_SQL = `SELECT app.transition_order(o.id, $3::uuid, 'in_progress', NULL, NULL, NULL, NULL, 'user') AS result
    FROM (SELECT id FROM orders WHERE tenant_id = $1 AND route_id = $2::uuid AND status IN ('assigned', 'accepted')
           ORDER BY id) o`;
const FACTOR_SQL = `SELECT f.factor FROM app.visible_unit_ids($2::uuid) v
    JOIN unit_drive_factors f ON f.tenant_id = $1 AND f.unit_id = v.unit_id WHERE v.unit_id = $3::uuid`;
// Өөрчлөгдөөгүй цагийн эх сурвалж хэвээр: явсныг нь нэмж тэмдэглэхэд GPS-ийн ирсэн цаг «гараар» болохгүй.
const VISIT_SQL = `UPDATE route_stops SET eta_arrive_at = NULL,
         arrived_source = CASE WHEN $4::timestamptz IS NULL THEN NULL
                               WHEN $4 = date_trunc('milliseconds', arrived_at) THEN arrived_source ELSE 'user' END,
         arrived_at = CASE WHEN $4 = date_trunc('milliseconds', arrived_at) THEN arrived_at ELSE $4 END,
         departed_source = CASE WHEN $5::timestamptz IS NULL THEN NULL
                                WHEN $5 = date_trunc('milliseconds', departed_at) THEN departed_source ELSE 'user' END,
         departed_at = CASE WHEN $5 = date_trunc('milliseconds', departed_at) THEN departed_at ELSE $5 END
   WHERE tenant_id = $1 AND route_id = $2::uuid AND id = $3::uuid RETURNING id`;
const PLAN_SQL = `UPDATE routes SET plan_version = $3, plan_error = $4, plan_distance_m = $5, plan_drive_s = $6,
         plan_end_at = $7::timestamptz, plan_path = ST_SetSRID(ST_GeomFromGeoJSON($8), 4326)
   WHERE tenant_id = $1 AND id = $2::uuid AND version = $3 RETURNING id`;
const PLAN_STOPS_SQL = `UPDATE route_stops s SET plan_leg_m = x.leg_m, plan_leg_s = x.leg_s, plan_arrive_at = x.arrive_at,
         plan_leave_at = x.leave_at
    FROM jsonb_to_recordset($3::jsonb) AS x(id uuid, leg_m float8, leg_s float8, arrive_at timestamptz, leave_at timestamptz)
   WHERE s.tenant_id = $1 AND s.route_id = $2::uuid AND s.id = x.id`;

interface LockRow {
  unit_id: string;
  version: number;
  started_at: Date | null;
}
interface RouteRow {
  id: string;
  unit_id: string;
  unit_name: string;
  date: string;
  start_at: Date;
  start_name: string | null;
  start_lat: number | null;
  start_lon: number | null;
  return_to_start: boolean;
  note: string | null;
  version: number;
  plan_version: number | null;
  plan_error: PlanError | null;
  plan_distance_m: number | null;
  plan_drive_s: number | null;
  plan_end_at: Date | null;
  plan_path: LonLat[] | null;
  started_at: Date | null;
  finished_at: Date | null;
  eta_at: Date | null;
  eta_error: EtaError | null;
  eta_end_at: Date | null;
}
interface StopRow {
  id: string;
  route_id: string;
  name: string | null;
  address: string;
  lat: number;
  lon: number;
  radius_m: number;
  service_s: number;
  plan_leg_m: number | null;
  plan_leg_s: number | null;
  plan_arrive_at: Date | null;
  plan_leave_at: Date | null;
  arrived_at: Date | null;
  arrived_source: VisitSource | null;
  departed_at: Date | null;
  departed_source: VisitSource | null;
  eta_arrive_at: Date | null;
}
interface ItemRow {
  route_id: string;
  stop_id: string;
  order_id: string;
  action: Action;
  current: boolean;
  status: OrderStatus;
  number: number;
  customer: string | null;
  phone: string | null;
  goods: string | null;
  weight_kg: number | null;
  volume_m3: number | null;
  from_at: Date | null;
  to_at: Date | null;
}
type OrderRow = { id: string; number: number; status: OrderStatus; route_id: string | null } & {
  [K in `${Action}_name` | `${Action}_address`]: string | null;
} & { [K in `${Action}_lat` | `${Action}_lon` | `${Action}_radius`]: number | null } & {
  [K in `${Action}_from` | `${Action}_to`]: Date | null;
};
type PlanError = 'unavailable' | 'no_route';
type EtaError = 'position' | PlanError;
type VisitSource = 'gps' | 'user';
type Range = { from: string; to: string };
interface ResolvedStop {
  id: string;
  name: string | null;
  address: string;
  location: LatLon;
  radius_m: number;
  service_s: number;
  from: string | null;
  to: string | null;
  orders: StopInput['orders'];
}
export interface StopView {
  id: string;
  name: string | null;
  address: string;
  location: LatLon;
  radius_m: number;
  service_min: number;
  window: { from: string | null; to: string | null };
  plan: { leg_m: number; leg_s: number; arrive_at: string; leave_at: string; late: boolean } | null;
  arrived: { at: string; source: VisitSource } | null;
  departed: { at: string; source: VisitSource } | null;
  /** Дараалал зөрж очсон. */
  out_of_order: boolean;
  eta: { arrive_at: string; range: Range | null; late: boolean } | null;
  orders: Omit<ItemRow, 'route_id' | 'stop_id' | 'current' | 'from_at' | 'to_at'>[];
}
interface PlanView {
  distance_m: number;
  drive_s: number;
  end_at: string;
  path: LonLat[] | null;
}
export interface RouteView {
  id: string;
  unit: { id: string; name: string };
  date: string;
  status: 'planned' | 'in_progress' | 'done';
  start_at: string;
  start: { name: string; location: LatLon } | null;
  return_to_start: boolean;
  note: string | null;
  version: number;
  plan: PlanView | null;
  plan_error: PlanError | null;
  started_at: string | null;
  finished_at: string | null;
  /** Явж буй маршрутын сүүлийн тооцоо. `stale` — шинэчлэгдэж чадаагүй. */
  eta: { computed_at: string | null; stale: boolean; error: EtaError | null; end_at: string | null; end_range: Range | null } | null;
  stops: StopView[];
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function routeId(raw: string): string {
  const r = z.guid().safeParse(raw);
  if (!r.success) throw new BadRequestException('route_id: UUID биш');
  return r.data.toLowerCase();
}
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const isLate = (arrive: string, to: string | null): boolean => to !== null && arrive > to;
const ACTIONS: readonly Action[] = ['pickup', 'dropoff'];
const TERMINAL: readonly OrderStatus[] = ['delivered', 'failed', 'cancelled'];
/** Энэ төлөвт захиалгыг маршрутаас хасаж болно; бусад нь замд гарсан, эсвэл түүх. */
const removable = (i: ItemRow): boolean => i.current && ['assigned', 'accepted', 'cancelled'].includes(i.status);

const routeStatus = (items: readonly ItemRow[]): RouteView['status'] => {
  if (items.every((i) => TERMINAL.includes(i.status))) return 'done';
  return items.some((i) => ['in_progress', 'delivered', 'failed'].includes(i.status)) ? 'in_progress' : 'planned';
};

const visit = (at: Date | null, source: VisitSource | null): StopView['arrived'] =>
  at === null ? null : { at: at.toISOString(), source: source ?? 'gps' };

function view(r: RouteRow, stops: readonly StopRow[], items: readonly ItemRow[]): RouteView {
  const running = r.started_at !== null && r.finished_at === null;
  const computed = r.eta_at;
  const range = (at: Date): Range | null => etaRange(at, computed ?? at);
  const progress = stops.map((s) => ({
    arrived_at: s.arrived_at,
    open: items.some((i) => i.stop_id === s.id && i.current && !TERMINAL.includes(i.status)),
  }));
  const planned = r.plan_version === r.version;
  const ok = planned && r.plan_error === null && r.plan_end_at !== null;
  return {
    id: r.id,
    unit: { id: r.unit_id, name: r.unit_name },
    date: r.date,
    status: routeStatus(items),
    start_at: r.start_at.toISOString(),
    start:
      r.start_name === null || r.start_lat === null || r.start_lon === null
        ? null
        : { name: r.start_name, location: { lat: r.start_lat, lon: r.start_lon } },
    return_to_start: r.return_to_start,
    note: r.note,
    version: r.version,
    plan: ok
      ? {
          distance_m: r.plan_distance_m ?? 0,
          drive_s: r.plan_drive_s ?? 0,
          end_at: (r.plan_end_at as Date).toISOString(),
          path: r.plan_path,
        }
      : null,
    // Хадгалсны дараа тооцоо бичигдэж амжаагүй (процесс унасан) бол ч дахин тооцох боломжтой байна.
    plan_error: ok ? null : (r.plan_error ?? 'unavailable'),
    started_at: iso(r.started_at),
    finished_at: iso(r.finished_at),
    eta: running
      ? {
          computed_at: iso(computed),
          stale: etaStale(computed, r.eta_error, Date.now()),
          error: r.eta_error,
          end_at: iso(r.eta_end_at),
          end_range: r.eta_end_at && range(r.eta_end_at),
        }
      : null,
    stops: stops.map((s, i) => {
      const here = items.filter((i) => i.stop_id === s.id);
      const window = stopWindow(here.filter((i) => i.current && i.status !== 'cancelled').map((i) => ({ from: iso(i.from_at), to: iso(i.to_at) })));
      const [arrive, leave] = [iso(s.plan_arrive_at), iso(s.plan_leave_at)];
      return {
        id: s.id,
        name: s.name,
        address: s.address,
        location: { lat: s.lat, lon: s.lon },
        radius_m: s.radius_m,
        service_min: Math.round(s.service_s / 60),
        window,
        plan:
          ok && arrive !== null && leave !== null
            ? {
                leg_m: s.plan_leg_m ?? 0,
                leg_s: s.plan_leg_s ?? 0,
                arrive_at: arrive,
                leave_at: leave,
                late: isLate(arrive, window.to),
              }
            : null,
        arrived: visit(s.arrived_at, s.arrived_source),
        departed: visit(s.departed_at, s.departed_source),
        out_of_order: outOfOrder(progress, i),
        eta:
          running && s.arrived_at === null && s.eta_arrive_at
            ? { arrive_at: s.eta_arrive_at.toISOString(), range: range(s.eta_arrive_at), late: isLate(s.eta_arrive_at.toISOString(), window.to) }
            : null,
        orders: here.map((i) => ({
          order_id: i.order_id,
          action: i.action,
          number: i.number,
          status: i.status,
          customer: i.customer,
          phone: i.phone,
          goods: i.goods,
          weight_kg: i.weight_kg,
          volume_m3: i.volume_m3,
        })),
      };
    }),
  };
}

async function load(
  tx: TenantTx,
  p: Principal,
  f: { id?: string; date?: string; after?: string | undefined; limit: number },
): Promise<RouteView[]> {
  const rows = await tx.query<RouteRow>(ROUTES_SQL, [
    p.tenantId, p.userId, f.id ?? null, f.date ?? null, f.after ?? null, f.limit,
  ]);
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const stops = await tx.query<StopRow>(STOPS_SQL, [p.tenantId, ids]);
  const items = await tx.query<ItemRow>(ITEMS_SQL, [p.tenantId, ids]);
  return rows.map((r) =>
    view(
      r,
      stops.filter((s) => s.route_id === r.id),
      items.filter((i) => i.route_id === r.id),
    ),
  );
}

/** Оролтын цэгүүдийг захиалгын хуулбараар дүүргэж, бүх дүрмийг шалгана. Захиалгуудыг түгжинэ. */
async function resolve(
  tx: TenantTx,
  p: Principal,
  id: string | null,
  input: readonly StopInput[],
): Promise<{ stops: ResolvedStop[]; add: string[]; items: ItemRow[] }> {
  const oldStops = id ? await tx.query<StopRow>(STOPS_SQL, [p.tenantId, [id]]) : [];
  const items = id ? await tx.query<ItemRow>(ITEMS_SQL, [p.tenantId, [id]]) : [];
  const existing = new Set(items.map((i) => i.order_id));
  const wanted = [...new Set(input.flatMap((s) => s.orders.map((x) => x.order_id)))];
  const orders = new Map(
    (await tx.query<OrderRow>(ORDERS_SQL, [p.tenantId, wanted, p.userId, [...existing]])).map((o) => [o.id, o]),
  );
  if (wanted.some((w) => !orders.has(w))) throw new BadRequestException('stops: захиалга олдсонгүй');
  const label = (orderId: string): string => `№ ${String(orders.get(orderId)?.number ?? '')}`;

  const add: string[] = [];
  const expected = new Map<string, Action[]>();
  for (const o of orders.values()) {
    if (existing.has(o.id)) {
      expected.set(o.id, items.filter((i) => i.order_id === o.id).map((i) => i.action));
      continue;
    }
    if (o.route_id !== null) throw new ConflictException(`${label(o.id)}: өөр маршрутад орсон байна`);
    if (o.status !== 'new') throw new ConflictException(`${label(o.id)}: төлөв нь өөрчлөгдсөн байна`);
    const actions = ACTIONS.filter((a) => o[`${a}_address`] !== null);
    if (actions.some((a) => o[`${a}_lat`] === null)) {
      throw new BadRequestException(`${label(o.id)}: байршлыг газрын зураг дээр тэмдэглэнэ үү`);
    }
    expected.set(o.id, actions);
    add.push(o.id);
  }
  const bad = sequenceError(input, expected);
  if (bad) throw new BadRequestException(`${label(bad.orderId)}: ${bad.message}`);
  const gone = items.find((i) => !orders.has(i.order_id) && !removable(i));
  if (gone) {
    throw new ConflictException(`№ ${String(gone.number)}: замд гарсан, эсвэл дууссан захиалгыг маршрутаас хасахгүй`);
  }

  const stored = new Map(oldStops.map((s) => [s.id, s]));
  const used = new Set<string>();
  const stops = input.map((s): ResolvedStop => {
    const old = s.id === undefined ? undefined : stored.get(s.id);
    if (s.id !== undefined && (!old || used.has(s.id))) throw new BadRequestException('stops.id: энэ маршрутын цэг биш');
    if (s.id !== undefined) used.add(s.id);
    const parts = s.orders.map(({ order_id, action }) => {
      const o = orders.get(order_id) as OrderRow;
      return {
        orderId: order_id,
        // Түүх болсон захиалгын хаяг дараа нь өөрчлөгдсөн байж болно: шалгахгүй.
        live: !existing.has(order_id) || o.route_id === id,
        cancelled: o.status === 'cancelled',
        name: o[`${action}_name`],
        address: o[`${action}_address`] ?? '',
        location: { lat: o[`${action}_lat`] ?? 0, lon: o[`${action}_lon`] ?? 0 },
        radius: o[`${action}_radius`] ?? 0,
        from: iso(o[`${action}_from`]),
        to: iso(o[`${action}_to`]),
      };
    });
    const first = parts[0];
    if (!first) throw new BadRequestException('stops: цэг бүрд захиалга байх ёстой');
    const location = old ? { lat: old.lat, lon: old.lon } : first.location;
    const live = parts.filter((x) => x.live);
    const far = live.find((x) => distanceM(location, x.location) > SAME_STOP_M);
    if (far) throw new BadRequestException(`${label(far.orderId)}: нэг цэгт нэгтгэхэд хэт хол`);
    return {
      id: s.id ?? randomUUID(),
      name: old ? old.name : first.name,
      address: old ? old.address : first.address,
      location,
      radius_m: Math.max(STOP_RADIUS_M, old?.radius_m ?? 0, ...live.map((x) => x.radius)),
      service_s: s.service_min * 60,
      ...stopWindow(live.filter((x) => !x.cancelled)),
      orders: s.orders,
    };
  });
  return { stops, add, items };
}

@NeedsModule('delivery')
@Controller('v1/routes')
export class RoutesController {
  private readonly log = new Logger(RoutesController.name);
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(RoutePlanner) private readonly planner: RoutePlanner,
  ) {}

  /** Гараар тэмдэглэх, засах: GPS үүнийг дарж бичихгүй. */
  @Put(':route_id/stops/:stop_id/visit')
  async visit(
    @CurrentPrincipal() p: Principal,
    @Param('route_id') raw: string,
    @Param('stop_id') rawStop: string,
    @Body() body: unknown,
  ): Promise<RouteView> {
    RoutesController.allow(p);
    const id = routeId(raw);
    const stop = parse(z.guid({ error: 'stop_id: UUID биш' }), rawStop);
    const b = parse(VisitBody, body);
    if ([b.arrived_at, b.departed_at].some((x) => x !== null && Date.parse(x) > Date.now() + 60_000)) {
      throw new BadRequestException('Ирээдүйн цаг байж болохгүй');
    }
    return this.db.withTenant(p.tenantId, async (tx) => {
      const { started_at } = await this.#lock(tx, p, id);
      if (started_at === null) throw new ConflictException('Маршрут замд гараагүй байна');
      const done = await tx.query(VISIT_SQL, [p.tenantId, id, stop, b.arrived_at, b.departed_at]);
      if (done.length === 0) throw new NotFoundException();
      // Ирэх цагийг дараагийн ээлжийг хүлээлгүй дахин тооцуулна.
      await tx.query('UPDATE routes SET eta_claimed_at = NULL WHERE tenant_id = $1 AND id = $2::uuid', [p.tenantId, id]);
      const [route] = await load(tx, p, { id, limit: 1 });
      if (!route) throw new NotFoundException();
      return route;
    });
  }

  private static allow(p: Principal): void {
    if (!p.permissions.includes('orders.manage')) throw new ForbiddenException();
  }

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: RouteView[]; next_cursor: string | null }> {
    RoutesController.allow(p);
    const q = parse(ListQuery, query);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      load(tx, p, { date: q.date, after: q.after, limit: q.limit + 1 }),
    );
    const data = rows.slice(0, q.limit);
    return { data, next_cursor: rows.length > q.limit ? (data.at(-1)?.id ?? null) : null };
  }

  @SupportView()
  @Get(':route_id')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('route_id') raw: string): Promise<RouteView> {
    RoutesController.allow(p);
    return this.#one(p, routeId(raw));
  }

  /** Хадгалахгүйгээр зам, цагийг тооцно. */
  @Post('preview')
  @HttpCode(200)
  async preview(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
  ): Promise<{ plan: PlanView | null; plan_error: PlanError | null; stops: Pick<StopView, 'window' | 'plan'>[] }> {
    RoutesController.allow(p);
    const b = parse(PreviewBody, body);
    const { stops, factor } = await this.db.withTenant(p.tenantId, async (tx) => {
      const unit = b.route_id ? (await this.#lock(tx, p, b.route_id)).unit_id : null;
      const { stops } = await resolve(tx, p, b.route_id ?? null, b.stops);
      return { stops, factor: await this.#factor(tx, p, b.unit_id ?? unit) };
    });
    const { plan, error } = await this.#plan({ ...b, stops }, factor);
    return {
      plan: plan && { distance_m: plan.distance_m, drive_s: plan.drive_s, end_at: plan.end_at, path: plan.path },
      plan_error: error,
      stops: stops.map((s, i) => {
        const x = plan?.stops[i];
        return { window: { from: s.from, to: s.to }, plan: x ? { ...x, late: isLate(x.arrive_at, s.to) } : null };
      }),
    };
  }

  @Post()
  @HttpCode(201)
  async create(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<RouteView> {
    RoutesController.allow(p);
    const b = parse(CreateBody, body);
    const saved = await this.db.withTenant(p.tenantId, async (tx) => {
      const unit = await this.#unit(tx, p, b.unit_id);
      const { stops, add } = await resolve(tx, p, null, b.stops);
      const [row] = await tx.query<{ id: string; version: number; date: string }>(INSERT_SQL, [
        p.tenantId, b.unit_id, b.start_at, b.start?.name ?? null, b.start?.location.lon ?? null,
        b.start?.location.lat ?? null, b.return_to_start, b.note, p.userId,
      ]);
      if (!row) throw new Error('маршрут үүссэнгүй');
      await this.#writeStops(tx, p, row.id, stops);
      await this.#assign(tx, p, add, row.id, { unit_id: b.unit_id, unit, date: row.date });
      return { ...row, stops };
    });
    await this.#savePlan(p, saved.id, saved.version, b.unit_id, { ...b, stops: saved.stops });
    res.header('Location', `/v1/routes/${saved.id}`);
    return this.#one(p, saved.id);
  }

  /** Бүтнээр нь солино. Замд гарсан, дууссан захиалга үлдэх ёстой. */
  @Put(':route_id')
  async replace(@CurrentPrincipal() p: Principal, @Param('route_id') raw: string, @Body() body: unknown): Promise<RouteView> {
    RoutesController.allow(p);
    const id = routeId(raw);
    const b = parse(ReplaceBody, body);
    const saved = await this.db.withTenant(p.tenantId, async (tx) => {
      const route = await this.#lock(tx, p, id);
      if (route.version !== b.version) {
        throw new ConflictException('Маршрутыг өөр хүн өөрчилсөн байна. Шинэчилж үзнэ үү');
      }
      const [before] = await load(tx, p, { id, limit: 1 });
      if (!before) throw new NotFoundException();
      const { stops, add, items } = await resolve(tx, p, id, b.stops);
      const moved = route.unit_id !== b.unit_id;
      if (moved && items.some((i) => !removable(i))) {
        throw new ConflictException('Эхэлсэн маршрутын машиныг солихгүй');
      }
      const unit = moved ? await this.#unit(tx, p, b.unit_id) : before.unit.name;
      const [row] = await tx.query<{ id: string; version: number; date: string }>(UPDATE_SQL, [
        p.tenantId, b.unit_id, b.start_at, b.start?.name ?? null, b.start?.location.lon ?? null,
        b.start?.location.lat ?? null, b.return_to_start, b.note, id,
      ]);
      if (!row) throw new NotFoundException();
      const kept = new Set(stops.flatMap((s) => s.orders.map((x) => x.order_id)));
      const planned = items.filter((i) => ['assigned', 'accepted'].includes(i.status) && kept.has(i.order_id));
      // Машин солигдвол үлдэж буй захиалга ч шинээр оноогдоно: жолоочийн зөвшөөрөл, түүх нь шинэ машинд хамаарна.
      const again = moved ? planned.map((i) => i.order_id) : [];
      const drop = items.filter((i) => !kept.has(i.order_id)).map((i) => i.order_id);
      await tx.query('DELETE FROM route_stop_orders WHERE tenant_id = $1 AND route_id = $2::uuid', [p.tenantId, id]);
      await tx.query(
        'DELETE FROM route_stops WHERE tenant_id = $1 AND route_id = $2::uuid AND id <> ALL($3::uuid[])',
        [p.tenantId, id, stops.map((s) => s.id)],
      );
      await this.#writeStops(tx, p, id, stops);
      await this.#assign(tx, p, [...drop, ...again], null, {
        unit_id: before.unit.id, unit: before.unit.name, date: before.date,
      });
      await this.#assign(tx, p, [...add, ...again], id, { unit_id: b.unit_id, unit, date: row.date });
      return { ...row, stops };
    });
    await this.#savePlan(p, id, saved.version, b.unit_id, { ...b, stops: saved.stops });
    return this.#one(p, id);
  }

  /** Эхлээгүй маршрутыг устгаж, захиалгуудыг нь чөлөөлнө. */
  @Delete(':route_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('route_id') raw: string): Promise<void> {
    RoutesController.allow(p);
    const id = routeId(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await this.#lock(tx, p, id);
      const [route] = await load(tx, p, { id, limit: 1 });
      if (!route) throw new NotFoundException();
      const items = await tx.query<ItemRow>(ITEMS_SQL, [p.tenantId, [id]]);
      if (items.some((i) => !removable(i))) throw new ConflictException('Эхэлсэн маршрутыг устгахгүй');
      const info = { unit_id: route.unit.id, unit: route.unit.name, date: route.date };
      await this.#assign(tx, p, items.map((i) => i.order_id), null, info);
      await tx.query('DELETE FROM routes WHERE tenant_id = $1 AND id = $2::uuid', [p.tenantId, id]);
    });
  }

  /** Оноосон бүх захиалгыг «Замдаа» болгоно. */
  @Post(':route_id/start')
  @HttpCode(200)
  async start(@CurrentPrincipal() p: Principal, @Param('route_id') raw: string): Promise<RouteView> {
    RoutesController.allow(p);
    const id = routeId(raw);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await this.#lock(tx, p, id);
      const done = await tx.query<{ result: string }>(START_SQL, [p.tenantId, id, p.userId]);
      if (done.length === 0) throw new ConflictException('Эхлүүлэх захиалга алга');
      const [route] = await load(tx, p, { id, limit: 1 });
      if (!route) throw new NotFoundException();
      return route;
    });
  }

  /** Зам, цагийг дахин тооцно: өмнө нь үйлчилгээ ажиллаагүй, эсвэл захиалгын цаг өөрчлөгдсөн. */
  @Post(':route_id/plan')
  @HttpCode(200)
  async replan(@CurrentPrincipal() p: Principal, @Param('route_id') raw: string): Promise<RouteView> {
    RoutesController.allow(p);
    const id = routeId(raw);
    const r = await this.#one(p, id);
    await this.#savePlan(p, id, r.version, r.unit.id, {
      ...r,
      stops: r.stops.map((s) => ({ id: s.id, location: s.location, service_s: s.service_min * 60, from: s.window.from })),
    });
    return this.#one(p, id);
  }

  async #one(p: Principal, id: string): Promise<RouteView> {
    const [r] = await this.db.withTenant(p.tenantId, (tx) => load(tx, p, { id, limit: 1 }));
    if (!r) throw new NotFoundException();
    return r;
  }

  async #lock(tx: TenantTx, p: Principal, id: string): Promise<LockRow> {
    const [r] = await tx.query<LockRow>(LOCK_SQL, [p.tenantId, id, p.userId]);
    if (!r) throw new NotFoundException();
    return r;
  }

  async #unit(tx: TenantTx, p: Principal, unitId: string): Promise<string> {
    const [u] = await tx.query<{ name: string }>(UNIT_SQL, [p.userId, unitId]);
    if (!u) throw new BadRequestException('unit_id: машин олдсонгүй');
    return u.name;
  }

  async #writeStops(tx: TenantTx, p: Principal, id: string, stops: readonly ResolvedStop[]): Promise<void> {
    const rows = stops.map((s, i) => ({
      id: s.id, position: i + 1, name: s.name, address: s.address, ...s.location, radius_m: s.radius_m, service_s: s.service_s,
    }));
    await tx.query(UPSERT_STOPS_SQL, [p.tenantId, id, JSON.stringify(rows)]);
    const items = stops.flatMap((s) => s.orders.map((o) => ({ stop_id: s.id, ...o })));
    await tx.query(INSERT_ITEMS_SQL, [p.tenantId, id, JSON.stringify(items)]);
  }

  async #assign(tx: TenantTx, p: Principal, ids: readonly string[], route: string | null, info: object): Promise<void> {
    if (ids.length === 0) return;
    const args = [[...new Set(ids)], route, p.userId, JSON.stringify(info)];
    const rows = await tx.query<{ id: string; result: string }>(ASSIGN_SQL, args);
    if (rows.some((r) => r.result !== 'ok')) throw new ConflictException('Захиалгын төлөв өөрчлөгдсөн байна. Шинэчилж үзнэ үү');
  }

  /** Машины өөрийнх нь хурдны засвар; хэмжигдээгүй бол анхдагч. */
  async #factor(tx: TenantTx, p: Principal, unitId: string | null): Promise<number | undefined> {
    if (unitId === null) return undefined;
    const [f] = await tx.query<{ factor: number }>(FACTOR_SQL, [p.tenantId, p.userId, unitId]);
    return f?.factor;
  }

  async #plan(r: PlanInput, factor: number | undefined): Promise<{ plan: Plan | null; error: PlanError | null }> {
    const points = waypoints(r);
    try {
      const road = points.length < 2 ? { legs: [], path: [] } : await this.planner.plan(points);
      return road ? { plan: schedule(r, road, factor), error: null } : { plan: null, error: 'no_route' };
    } catch (err) {
      if (!(err instanceof RoutePlannerUnavailableError)) throw err;
      this.log.warn(`Valhalla боломжгүй: ${(err.cause as Error | undefined)?.message ?? err.message}`);
      return { plan: null, error: 'unavailable' };
    }
  }

  async #savePlan(
    p: Principal,
    id: string,
    version: number,
    unitId: string,
    r: PlanInput & { stops: readonly { id: string }[] },
  ): Promise<void> {
    const factor = await this.db.withTenant(p.tenantId, (tx) => this.#factor(tx, p, unitId));
    const { plan, error } = await this.#plan(r, factor);
    const path = plan?.path ? JSON.stringify({ type: 'LineString', coordinates: plan.path }) : null;
    await this.db.withTenant(p.tenantId, async (tx) => {
      const saved = await tx.query(PLAN_SQL, [
        p.tenantId, id, version, error, plan?.distance_m ?? null, plan?.drive_s ?? null, plan?.end_at ?? null, path,
      ]);
      // Энэ хооронд өөр хүн засвал тэр хүний тооцоо хүчинтэй.
      if (saved.length === 0 || !plan) return;
      const rows = plan.stops.map((s, i) => ({ id: r.stops[i]?.id, ...s }));
      await tx.query(PLAN_STOPS_SQL, [p.tenantId, id, JSON.stringify(rows)]);
    });
  }
}
