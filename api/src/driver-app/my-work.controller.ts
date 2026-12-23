import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, driverOf, ForDriver, type Principal } from '../auth/principal';
import { sniffImage } from '../common/image';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { parse, pathId } from '../drivers/shared';
import { FAIL_REASONS, type OrderStatus, time } from '../orders/order-data';
import { orderFileKey } from '../orders/order-files.controller';
import { ProofLocator } from '../orders/proof-location';
import { insertProof, listProofs, ProofBody, type ProofLocation } from '../orders/proofs';
import { unavailable } from '../storage/http';
import { ObjectStorage } from '../storage/object-storage';

// OpenAPI `listMyRoutes`, `putMyOrderFile`, `sendMyAction` (ADR-0022 §4–5). Жолооч ОДОО оноогдсон машиныхаа гурван өдрийн
// ажлыг харна; үйлдлийн эрхийг БОЛСОН цагаар нь шалгана. Хэрэгжүүлж болохгүй хүргэлтийг хаяхгүй: диспетчерт `review`.

export const MAX_ACTION_AGE_MS = 30 * 86_400_000;
/** Төхөөрөмж, серверийн цагийн үүнээс их зөрүүг засна. */
const MAX_SKEW_MS = 60_000;
const MAX_FILES = 50;

const ROUTES_SQL = `SELECT r.id::text AS id, r.service_date::text AS date, (now() AT TIME ZONE t.timezone)::date::text AS today,
         r.start_at, r.started_at, r.note,
         r.start_name, r.return_to_start
    FROM routes r JOIN tenants t ON t.id = r.tenant_id
    JOIN driver_assignments a ON a.tenant_id = r.tenant_id AND a.unit_id = r.unit_id
   WHERE r.tenant_id = $1 AND a.driver_id = $2::uuid AND a.started_at <= now() AND a.ended_at IS NULL
     AND r.service_date BETWEEN (now() AT TIME ZONE t.timezone)::date - 1 AND (now() AT TIME ZONE t.timezone)::date + 1
   ORDER BY r.service_date, r.start_at, r.id`;
const STOPS_SQL = `SELECT id::text AS id, route_id::text AS route_id, name, address, ST_Y(location) AS lat, ST_X(location) AS lon,
         plan_arrive_at, eta_arrive_at, arrived_at, departed_at
    FROM route_stops WHERE tenant_id = $1 AND route_id = ANY($2::uuid[]) ORDER BY route_id, position`;
// Амжилтгүй болоод өөр маршрутад шилжсэн захиалга энд амжилтгүй хэвээр (routes.controller.ts-тэй ижил).
const ITEMS_SQL = `SELECT i.stop_id::text AS stop_id, i.action, o.id::text AS id, o.number::float8 AS number,
         CASE WHEN o.route_id IS NOT DISTINCT FROM i.route_id THEN o.status ELSE 'failed' END AS status,
         o.customer, o.phone, o.goods, o.weight_kg, o.volume_m3, o.note,
         CASE i.action WHEN 'pickup' THEN o.pickup_from ELSE o.dropoff_from END AS from_at,
         CASE i.action WHEN 'pickup' THEN o.pickup_to ELSE o.dropoff_to END AS to_at,
         EXISTS (SELECT 1 FROM driver_actions x WHERE x.tenant_id = o.tenant_id AND x.order_id = o.id
                    AND x.driver_id = $3::uuid AND x.result = 'review' AND x.resolution IS NULL) AS review
    FROM route_stop_orders i JOIN orders o ON o.tenant_id = i.tenant_id AND o.id = i.order_id
   WHERE i.tenant_id = $1 AND i.route_id = ANY($2::uuid[]) ORDER BY o.number, i.action`;

const HELD = `a.tenant_id = $1 AND a.driver_id = $3::uuid AND a.started_at <= $4::timestamptz
              AND (a.ended_at IS NULL OR a.ended_at > $4::timestamptz)`;
// Захиалга одоо явж буй, эсвэл үйлдэл болох үед явж байсан машинд тухайн мөчид оноогдсон байсан уу (`unit`); хэзээ нэгэн
// цагт энэ жолоочийн машинд байсан уу (`known`): огт холбоогүй захиалга байхгүйтэй адил.
const ORDER_SQL = `SELECT o.status, r.unit_id::text AS route_unit,
         (SELECT a.unit_id::text FROM driver_assignments a
           WHERE ${HELD} AND a.unit_id::text IN (r.unit_id::text,
             (SELECT e.changes #>> '{route,1,unit_id}' FROM order_events e
               WHERE e.tenant_id = o.tenant_id AND e.order_id = o.id AND e.changes ? 'route' AND e.recorded_at <= $4::timestamptz
               ORDER BY e.id DESC LIMIT 1)) LIMIT 1) AS unit,
         EXISTS (SELECT 1 FROM driver_assignments a
                  WHERE a.tenant_id = $1 AND a.driver_id = $3::uuid AND a.started_at <= now()
                    AND (a.unit_id = r.unit_id OR EXISTS (
                      SELECT 1 FROM order_events e
                       WHERE e.tenant_id = o.tenant_id AND e.order_id = o.id AND e.changes ? 'route'
                         AND a.unit_id::text IN (e.changes #>> '{route,0,unit_id}', e.changes #>> '{route,1,unit_id}')))) AS known
    FROM orders o LEFT JOIN routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
   WHERE o.tenant_id = $1 AND o.id = $2::uuid`;
// Эхлээд маршрут, дараа нь захиалга: orders.controller.ts-ийн дараалал.
const LOCK_ORDER_ROUTE_SQL = `SELECT r.id FROM routes r
   WHERE r.tenant_id = $1 AND r.id = (SELECT o.route_id FROM orders o WHERE o.tenant_id = $1 AND o.id = $2::uuid)
   FOR UPDATE`;
const LOCK_ORDER_SQL = 'SELECT id FROM orders WHERE tenant_id = $1 AND id = $2::uuid FOR UPDATE';
const ROUTE_SQL = `SELECT r.id, r.started_at IS NOT NULL AS started FROM routes r
   WHERE r.tenant_id = $1 AND r.id = $2::uuid
     AND EXISTS (SELECT 1 FROM driver_assignments a WHERE ${HELD} AND a.unit_id = r.unit_id)
   FOR UPDATE OF r`;
const TRANSITION_SQL = `SELECT app.transition_order($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7::timestamptz, 'device') AS result`;
const MOVE_ALL_SQL = `SELECT app.transition_order(o.id, $3::uuid, $4, NULL, NULL, NULL, $5::timestamptz, 'device') AS result
    FROM (SELECT id FROM orders WHERE tenant_id = $1 AND route_id = $2::uuid AND status = ANY($6::text[]) ORDER BY id) o`;
// Хожуу синк: GPS-ийн ирсэн/явсныг бодит гарсан цагаас нь хойш тооцуулна.
const STARTED_SQL = `UPDATE routes SET started_at = $3::timestamptz
   WHERE tenant_id = $1 AND id = $2::uuid AND started_at > $3::timestamptz`;
// Аль хэдийн тэмдэглэснийг (GPS эсвэл хүн) дарж бичихгүй.
const ARRIVE_SQL = `UPDATE route_stops SET arrived_at = $4::timestamptz, arrived_source = 'user', eta_arrive_at = NULL
   WHERE tenant_id = $1 AND route_id = $2::uuid AND id = $3::uuid AND arrived_at IS NULL`;
const DEPART_SQL = `UPDATE route_stops SET departed_at = greatest($4::timestamptz, arrived_at), departed_source = 'user',
         arrived_at = coalesce(arrived_at, $4::timestamptz), arrived_source = coalesce(arrived_source, 'user'), eta_arrive_at = NULL
   WHERE tenant_id = $1 AND route_id = $2::uuid AND id = $3::uuid AND departed_at IS NULL`;
const STOP_SQL = 'SELECT 1 FROM route_stops WHERE tenant_id = $1 AND route_id = $2::uuid AND id = $3::uuid';
const RE_ETA_SQL = 'UPDATE routes SET eta_claimed_at = NULL WHERE tenant_id = $1 AND id = $2::uuid';

const BEGIN_SQL = `INSERT INTO driver_actions (tenant_id, id, driver_id, kind, route_id, stop_id, order_id, occurred_at, result)
  VALUES ($1, $2::uuid, $3::uuid, $4, $5::uuid, $6::uuid, $7::uuid, $8::timestamptz, 'applied')
  ON CONFLICT (tenant_id, id) DO NOTHING RETURNING id`;
const SENT_SQL = 'SELECT result, problem, driver_id::text AS driver FROM driver_actions WHERE tenant_id = $1 AND id = $2::uuid';
const END_SQL = `UPDATE driver_actions SET result = $3, problem = $4, details = $5::jsonb WHERE tenant_id = $1 AND id = $2::uuid`;
const KEEP_FILES_SQL = `UPDATE order_files SET attached = true WHERE tenant_id = $1 AND order_id = $2::uuid AND id = ANY($3::uuid[])
  RETURNING id`;

const FILE_SQL = `SELECT f.order_id::text AS "order", (SELECT count(*)::int FROM order_files n WHERE n.tenant_id = $1 AND n.order_id = $2::uuid) AS n
    FROM (SELECT 1) one LEFT JOIN order_files f ON f.tenant_id = $1 AND f.id = $3::uuid`;
const ADD_FILE_SQL = `INSERT INTO order_files (id, tenant_id, order_id, content_type, size_bytes, created_by)
  VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6::uuid) ON CONFLICT (id) DO NOTHING RETURNING id`;

const guid = (name: string) => z.guid({ error: `${name}: UUID биш` }).transform((v) => v.toLowerCase());
const base = {
  action_id: guid('action_id'),
  occurred_at: time('occurred_at'),
  /** Илгээх мөчид төхөөрөмжийн цаг: буруу цагтай утасны үйлдлийг зөв цагт нь тавина. */
  sent_at: time('sent_at'),
};
const ActionBody = z
  .discriminatedUnion('kind', [
    z.strictObject({ ...base, kind: z.enum(['accept', 'start']), route_id: guid('route_id') }),
    z.strictObject({ ...base, kind: z.enum(['arrive', 'depart']), route_id: guid('route_id'), stop_id: guid('stop_id') }),
    z.strictObject({ ...base, kind: z.literal('deliver'), order_id: guid('order_id'), proof: ProofBody }),
    z.strictObject({
      ...base,
      kind: z.literal('fail'),
      order_id: guid('order_id'),
      reason: z.enum(FAIL_REASONS, { error: 'reason: буруу' }),
      note: z.string().trim().min(1).max(1000, { error: 'note: 1000 тэмдэгтээс ихгүй' }).nullish(),
    }),
  ])
  .refine((b) => b.kind !== 'fail' || b.reason !== 'other' || b.note != null, { error: 'note: «Бусад» шалтгааныг тайлбарлана уу' });
type Action = z.infer<typeof ActionBody>;
type OrderAction = Extract<Action, { order_id: string }>;
type RouteAction = Exclude<Action, OrderAction>;

export type Problem = 'gone' | 'status' | 'not_assigned' | 'too_old' | 'proof_exists';
export interface ActionResult {
  result: 'applied' | 'skipped' | 'review';
  problem: Problem | null;
}
/** `driver_actions.details`: диспетчер хүлээн авбал энэ агуулгаар хэрэгжинэ. */
export interface ReviewDetails {
  proof?: Omit<z.infer<typeof ProofBody>, 'location'>;
  location?: ProofLocation | null;
  reason?: (typeof FAIL_REASONS)[number];
  note?: string | null;
}
const APPLIED: ActionResult = { result: 'applied', problem: null };
const review = (problem: Problem): ActionResult => ({ result: 'review', problem });
const skipped = (problem: Problem): ActionResult => ({ result: 'skipped', problem });

interface OrderState {
  status: OrderStatus;
  route_unit: string | null;
  unit: string | null;
  known: boolean;
}
interface RouteRow {
  id: string;
  date: string;
  today: string;
  start_at: Date;
  started_at: Date | null;
  note: string | null;
  start_name: string | null;
  return_to_start: boolean;
}
interface StopRow {
  id: string;
  route_id: string;
  name: string | null;
  address: string;
  lat: number;
  lon: number;
  plan_arrive_at: Date | null;
  eta_arrive_at: Date | null;
  arrived_at: Date | null;
  departed_at: Date | null;
}
interface ItemRow {
  stop_id: string;
  action: 'pickup' | 'dropoff';
  id: string;
  number: number;
  status: OrderStatus;
  customer: string | null;
  phone: string | null;
  goods: string | null;
  weight_kg: number | null;
  volume_m3: number | null;
  note: string | null;
  from_at: Date | null;
  to_at: Date | null;
  review: boolean;
}
export interface MyStop {
  id: string;
  name: string | null;
  address: string;
  location: { lat: number; lon: number };
  plan_arrive_at: string | null;
  eta_arrive_at: string | null;
  arrived_at: string | null;
  departed_at: string | null;
  orders: (Omit<ItemRow, 'stop_id' | 'from_at' | 'to_at'> & { from: string | null; to: string | null })[];
}
export interface MyRoute {
  id: string;
  date: string;
  /** Байгууллагын цагийн бүсээр өнөөдрөөс хэдэн өдөр: -1, 0, 1. */
  day: number;
  start_at: string;
  started_at: string | null;
  start_name: string | null;
  return_to_start: boolean;
  note: string | null;
  stops: MyStop[];
}
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;

/** Төхөөрөмжийн цагийн зөрүүг арилгаж, ирээдүйд гаргахгүй. */
export function occurredAt(occurred: string, sent: string, now: number): number {
  const skew = now - Date.parse(sent);
  return Math.min(now, Date.parse(occurred) + (Math.abs(skew) > MAX_SKEW_MS ? skew : 0));
}

@NeedsModule('delivery')
@Controller('v1/my')
@ForDriver()
export class MyWorkController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
    @Inject(ProofLocator) private readonly locator: ProofLocator,
  ) {}

  private static allow(p: Principal): string {
    if (!p.permissions.includes('orders.perform')) throw new ForbiddenException();
    return driverOf(p);
  }

  @Get('routes')
  @Header('Cache-Control', 'no-store')
  async routes(@CurrentPrincipal() p: Principal): Promise<{ data: MyRoute[] }> {
    const driver = MyWorkController.allow(p);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const routes = await tx.query<RouteRow>(ROUTES_SQL, [p.tenantId, driver]);
      if (routes.length === 0) return { data: [] };
      const ids = routes.map((r) => r.id);
      const stops = await tx.query<StopRow>(STOPS_SQL, [p.tenantId, ids]);
      const items = await tx.query<ItemRow>(ITEMS_SQL, [p.tenantId, ids, driver]);
      return {
        data: routes.map(({ today, ...r }) => ({
          ...r,
          day: (Date.parse(r.date) - Date.parse(today)) / 86_400_000,
          start_at: r.start_at.toISOString(),
          started_at: iso(r.started_at),
          stops: stops
            .filter((s) => s.route_id === r.id)
            .map((s) => ({
              id: s.id,
              name: s.name,
              address: s.address,
              location: { lat: s.lat, lon: s.lon },
              plan_arrive_at: iso(s.plan_arrive_at),
              eta_arrive_at: iso(s.eta_arrive_at),
              arrived_at: iso(s.arrived_at),
              departed_at: iso(s.departed_at),
              orders: items
                .filter((i) => i.stop_id === s.id)
                .map((i) => ({
                  id: i.id, number: i.number, action: i.action, status: i.status, review: i.review,
                  customer: i.customer, phone: i.phone, goods: i.goods, weight_kg: i.weight_kg, volume_m3: i.volume_m3, note: i.note,
                  from: iso(i.from_at), to: iso(i.to_at),
                })),
            })),
        })),
      };
    });
  }

  /** Файлын id-г апп үүсгэнэ: хариу нь алдагдвал дахин илгээхэд давхардахгүй. Байгаа файлыг дарж бичихгүй. */
  @Put('orders/:order_id/files/:file_id')
  @HttpCode(204)
  async putFile(
    @CurrentPrincipal() p: Principal,
    @Param('order_id') rawOrder: string,
    @Param('file_id') rawFile: string,
    @Body() body: unknown,
  ): Promise<void> {
    const driver = MyWorkController.allow(p);
    const order = pathId(rawOrder);
    const file = pathId(rawFile);
    if (!Buffer.isBuffer(body)) throw new UnsupportedMediaTypeException('image/jpeg, image/png эсвэл image/webp илгээнэ');
    const type = sniffImage(body);
    if (!type) throw new BadRequestException('Файл JPEG, PNG, WebP зураг биш');
    const exists = await this.db.withTenant(p.tenantId, async (tx) => {
      const [o] = await tx.query<OrderState>(ORDER_SQL, [p.tenantId, order, driver, new Date().toISOString()]);
      if (!o?.known) throw new NotFoundException();
      const [f] = await tx.query<{ order: string | null; n: number }>(FILE_SQL, [p.tenantId, order, file]);
      if (f?.order) {
        if (f.order !== order) throw new ConflictException('file_id: өөр захиалгад ашигласан');
        return true;
      }
      if ((f?.n ?? 0) >= MAX_FILES) throw new ConflictException(`Нэг захиалгад ${String(MAX_FILES)}-аас олон файл болохгүй`);
      return false;
    });
    if (exists) return;
    await this.storage.put(orderFileKey(p.tenantId, order, file), body, type).catch(unavailable);
    await this.db.withTenant(p.tenantId, async (tx) => {
      const added = await tx.query(ADD_FILE_SQL, [file, p.tenantId, order, type, body.length, p.userId]);
      if (added.length > 0) return;
      // Зэрэг илгээсэн ижил файл бол зүгээр.
      const [f] = await tx.query<{ order: string | null }>(FILE_SQL, [p.tenantId, order, file]);
      if (f?.order !== order) throw new ConflictException('file_id: өөр захиалгад ашигласан');
    });
  }

  @Post('actions')
  @HttpCode(200)
  async act(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<ActionResult> {
    const driver = MyWorkController.allow(p);
    const b = parse(ActionBody, body);
    const at = occurredAt(b.occurred_at, b.sent_at, Date.now());
    const when = new Date(at).toISOString();
    // Байршил тусдаа сангаас: transaction-ы гадна.
    const location = b.kind === 'deliver' ? await this.locate(p, driver, b.order_id, b.proof.location, at) : null;
    return this.db.withTenant(p.tenantId, async (tx) => {
      const begun = await tx.query(BEGIN_SQL, [
        p.tenantId, b.action_id, driver, b.kind,
        'route_id' in b ? b.route_id : null, 'stop_id' in b ? b.stop_id : null, 'order_id' in b ? await knownOrder(tx, p, driver, b.order_id, when) : null,
        when,
      ]);
      if (begun.length === 0) {
        const [old] = await tx.query<ActionResult & { driver: string | null }>(SENT_SQL, [p.tenantId, b.action_id]);
        if (old?.driver !== driver) throw new ConflictException('action_id: ашигласан');
        return { result: old.result, problem: old.problem };
      }
      const done = 'order_id' in b ? await onOrder(tx, p, driver, b, when, location) : await onRoute(tx, p, driver, b, when);
      if (done.result !== 'applied') {
        const details = done.result === 'review' && 'order_id' in b ? await keep(tx, p, b, location) : null;
        await tx.query(END_SQL, [p.tenantId, b.action_id, done.result, done.problem, details && JSON.stringify(details)]);
      }
      return done;
    });
  }

  private async locate(
    p: Principal,
    driver: string,
    order: string,
    sent: z.infer<typeof ProofBody>['location'],
    at: number,
  ): Promise<ProofLocation | null> {
    if (sent) return { lat: sent.lat, lon: sent.lon, source: 'device', accuracy_m: sent.accuracy_m ?? null };
    const [o] = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<OrderState>(ORDER_SQL, [p.tenantId, order, driver, new Date(at).toISOString()]),
    );
    return o?.unit ? this.locator.ofUnit(p.tenantId, o.unit, at) : null;
  }
}

/** Энэ жолоочтой огт холбоогүй захиалга — 404. */
export async function knownOrder(tx: TenantTx, p: Principal, driver: string, order: string, when: string): Promise<string> {
  const [o] = await tx.query<OrderState>(ORDER_SQL, [p.tenantId, order, driver, when]);
  if (!o?.known) throw new NotFoundException('Захиалга олдсонгүй');
  return order;
}

async function onOrder(
  tx: TenantTx, p: Principal, driver: string, b: OrderAction, when: string, location: ProofLocation | null,
): Promise<ActionResult> {
  await tx.query(LOCK_ORDER_ROUTE_SQL, [p.tenantId, b.order_id]);
  await tx.query(LOCK_ORDER_SQL, [p.tenantId, b.order_id]);
  const [o] = await tx.query<OrderState>(ORDER_SQL, [p.tenantId, b.order_id, driver, when]);
  if (!o) throw new NotFoundException();
  if (Date.parse(when) < Date.now() - MAX_ACTION_AGE_MS) return review('too_old');
  if (o.unit === null) return review('not_assigned');
  const target: OrderStatus = b.kind === 'deliver' ? 'delivered' : 'failed';
  if (o.status !== target) {
    const [r] = await tx.query<{ result: string }>(TRANSITION_SQL, [
      b.order_id, p.userId, target, b.kind === 'fail' ? b.reason : null, b.kind === 'fail' ? (b.note ?? null) : null, b.action_id, when,
    ]);
    // Цуцалсан захиалгыг хүргэж чадаагүй: диспетчер шийдэх зүйл алга.
    if (r?.result !== 'ok') return b.kind === 'fail' && o.status === 'cancelled' ? skipped('status') : review('status');
  } else if (b.kind === 'deliver' && (await listProofs(tx, p.tenantId, b.order_id)).some((x) => x.current)) {
    // Диспетчер өөрөө баталгаа хавсаргасан: алийг нь үлдээхийг тэр шийднэ.
    return review('proof_exists');
  }
  if (b.kind === 'deliver') {
    await insertProof(tx, p, b.order_id, b.proof, { action: b.action_id, reason: null, location });
  }
  return APPLIED;
}

async function onRoute(tx: TenantTx, p: Principal, driver: string, b: RouteAction, when: string): Promise<ActionResult> {
  const [r] = await tx.query<{ started: boolean }>(ROUTE_SQL, [p.tenantId, b.route_id, driver, when]);
  if (!r) return skipped('gone');
  if (!('stop_id' in b)) {
    const accept = b.kind === 'accept';
    const from = accept ? ['assigned'] : ['assigned', 'accepted'];
    const to = accept ? 'accepted' : 'in_progress';
    const moved = await tx.query(MOVE_ALL_SQL, [p.tenantId, b.route_id, p.userId, to, when, from]);
    if (!accept && moved.length > 0 && !r.started) await tx.query(STARTED_SQL, [p.tenantId, b.route_id, when]);
    return APPLIED;
  }
  const stop: unknown[] = [p.tenantId, b.route_id, b.stop_id];
  if (!r.started || (await tx.query(STOP_SQL, stop)).length === 0) return skipped('gone');
  await tx.query(b.kind === 'arrive' ? ARRIVE_SQL : DEPART_SQL, [...stop, when]);
  await tx.query(RE_ETA_SQL, [p.tenantId, b.route_id]);
  return APPLIED;
}

/** Шийдэх хүртэл агуулгыг хадгална; файлыг нь 7 хоногийн цэвэрлэгээнд устгуулахгүй. */
async function keep(tx: TenantTx, p: Principal, b: OrderAction, location: ProofLocation | null): Promise<ReviewDetails> {
  if (b.kind === 'fail') return { reason: b.reason, note: b.note ?? null };
  const { recipient, note, photos, signature } = b.proof;
  const proof = { recipient, note, photos, signature };
  const files = [...proof.photos, ...(proof.signature ? [proof.signature] : [])];
  if (files.length > 0 && (await tx.query(KEEP_FILES_SQL, [p.tenantId, b.order_id, files])).length !== files.length) {
    throw new BadRequestException('Хавсаргах файл олдсонгүй. Дахин илгээнэ үү');
  }
  return { proof, location };
}
