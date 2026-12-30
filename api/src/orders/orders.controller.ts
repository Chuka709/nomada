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
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowApiKey, reads } from '../auth/api-key';
import { NeedsModule } from '../access/modules';
import { actorOf, CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { type BatchError, parseBatch, rejectBatch } from '../common/batch';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import {
  apply,
  type Changes,
  CreateBody,
  diff,
  editBlock,
  EMPTY,
  FAIL_REASONS,
  ORDER_STATUSES,
  type OrderData,
  type OrderPatch,
  type OrderStatus,
  type PlaceCopy,
  placeIds,
  type Stop,
  time,
  unknownPlace,
  UpdateBody,
} from './order-data';
import { ProofLocator } from './proof-location';
import { insertProof, listProofs, ProofBody, ProofCreate, type ProofView } from './proofs';

// OpenAPI `listOrders` … `setOrderStatus` (M07, ADR-0021 1-р PR). Эрх `orders.manage`. Захиалга устахгүй, цуцлагдана.
// Төлөвийг зөвхөн `app.transition_order` өөрчилнө. Машинд оноосон захиалга тэр машиныг хардаг хүнд л харагдана.

export const MAX_ORDER_BATCH = 500;
/** Сүлжээгүй байсан төхөөрөмжийн үйлдлийг хэр хожуу хүлээж авах. */
const MAX_ACTION_AGE_MS = 30 * 86_400_000;
const OPEN: readonly OrderStatus[] = ['new', 'assigned', 'accepted', 'in_progress'];

const COLS = `id::text AS id, number::float8 AS number, external_id, status, status_at, attempt, customer, phone, goods,
         weight_kg, volume_m3, note,
         pickup_place_id::text AS pickup_place_id, pickup_name, pickup_address, pickup_from, pickup_to,
         ST_Y(pickup_location) AS pickup_lat, ST_X(pickup_location) AS pickup_lon,
         dropoff_place_id::text AS dropoff_place_id, dropoff_name, dropoff_address, dropoff_from, dropoff_to,
         ST_Y(dropoff_location) AS dropoff_lat, ST_X(dropoff_location) AS dropoff_lon, created_at, updated_at,
         (SELECT jsonb_build_object('id', r.id, 'date', r.service_date, 'unit_id', r.unit_id, 'unit_name', u.name)
            FROM routes r JOIN units u ON u.tenant_id = r.tenant_id AND u.id = r.unit_id
           WHERE r.tenant_id = orders.tenant_id AND r.id = orders.route_id) AS route`;
const LIST_SQL = `SELECT ${COLS} FROM orders
   WHERE tenant_id = $1
     AND ($2::text[] IS NULL OR status = ANY($2::text[]))
     AND ($3::text IS NULL OR external_id = $3)
     AND ($4::text IS NULL OR number::text = $4 OR external_id ILIKE $5 OR customer ILIKE $5 OR phone ILIKE $5
          OR dropoff_name ILIKE $5 OR dropoff_address ILIKE $5 OR goods ILIKE $5)
     AND ($6::timestamptz IS NULL OR coalesce(dropoff_to, dropoff_from) >= $6)
     AND ($7::timestamptz IS NULL OR coalesce(dropoff_from, dropoff_to) < $7)
     AND (NOT $8::boolean OR dropoff_location IS NULL)
     AND ($9::bigint IS NULL OR number < $9)
     AND (route_id IS NULL OR route_id IN (SELECT v.route_id FROM app.visible_route_ids($11::uuid) v))
   ORDER BY number DESC
   LIMIT $10`;
const GET_SQL = `SELECT ${COLS} FROM orders WHERE tenant_id = $1 AND id = $2::uuid
     AND (route_id IS NULL OR route_id IN (SELECT v.route_id FROM app.visible_route_ids($3::uuid) v))`;
const LOCK_SQL = `SELECT ${COLS} FROM orders WHERE tenant_id = $1 AND id = $2::uuid
     AND (route_id IS NULL OR route_id IN (SELECT v.route_id FROM app.visible_route_ids($3::uuid) v)) FOR UPDATE`;
// Төлөв солиход trigger маршрутыг нь түгждэг. Маршрутын засвар эхлээд маршрут, дараа нь захиалгаа түгждэг тул энд ч
// тэр дарааллаар: эс бөгөөс хоёул бие биенээ хүлээж түгжирнэ.
const LOCK_ROUTE_SQL = `SELECT r.id FROM routes r
   WHERE r.tenant_id = $1 AND r.id = (SELECT o.route_id FROM orders o WHERE o.tenant_id = $1 AND o.id = $2::uuid)
   FOR UPDATE`;
// Дарааллаар түгжинэ: зэрэг явсан хоёр импорт бие биенээ хүлээлгэж түгжрэхгүй.
const LOCK_EXTERNAL_SQL = `SELECT ${COLS} FROM orders WHERE tenant_id = $1 AND external_id = ANY($2::text[])
     AND (route_id IS NULL OR route_id IN (SELECT v.route_id FROM app.visible_route_ids($3::uuid) v))
   ORDER BY id FOR UPDATE`;
const SUMMARY_SQL = `SELECT status, count(*)::int AS n, (count(*) FILTER (WHERE dropoff_location IS NULL))::int AS unmarked
    FROM orders WHERE tenant_id = $1 AND status = ANY($2::text[])
     AND (route_id IS NULL OR route_id IN (SELECT v.route_id FROM app.visible_route_ids($3::uuid) v)) GROUP BY status`;
const TZ_SQL = 'SELECT timezone FROM tenants WHERE id = $1';
const PLACES_SQL = `SELECT id::text AS id, name, address, ST_Y(location) AS lat, ST_X(location) AS lon
    FROM places WHERE tenant_id = $1 AND id = ANY($2::uuid[]) FOR SHARE`;
const EVENTS_SQL = `SELECT e.id::float8 AS id, e.kind, e.from_status, e.to_status, e.attempt, e.reason, e.note,
         -- Урьд нь харагдахгүй машинд оноосон байсан бол нэрийг нь нууна.
         CASE WHEN e.changes ? 'route' AND NOT EXISTS (
                SELECT 1 FROM app.visible_unit_ids($3::uuid) v
                 WHERE v.unit_id::text IN (e.changes #>> '{route,0,unit_id}', e.changes #>> '{route,1,unit_id}'))
              THEN e.changes #- '{route,0,unit}' #- '{route,0,unit_id}' #- '{route,1,unit}' #- '{route,1,unit_id}'
              ELSE e.changes END AS changes,
         e.source, coalesce(u.display_name, k.name) AS actor, e.occurred_at, e.recorded_at
    FROM order_events e LEFT JOIN users u ON u.tenant_id = e.tenant_id AND u.id = e.actor_id
    LEFT JOIN api_keys k ON k.tenant_id = e.tenant_id AND k.id = e.api_key_id
   WHERE e.tenant_id = $1 AND e.order_id = $2::uuid
   ORDER BY e.id DESC LIMIT 200`;
const INSERT_SQL = `INSERT INTO orders
    (tenant_id, external_id, customer, phone, goods, weight_kg, volume_m3, note,
     pickup_place_id, pickup_name, pickup_address, pickup_location, pickup_from, pickup_to,
     dropoff_place_id, dropoff_name, dropoff_address, dropoff_location, dropoff_from, dropoff_to, created_by)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8,
     $9, $10, $11, ST_SetSRID(ST_MakePoint($12::float8, $13::float8), 4326), $14, $15,
     $16, $17, $18, ST_SetSRID(ST_MakePoint($19::float8, $20::float8), 4326), $21, $22, $23::uuid)
  RETURNING ${COLS}`;
const UPDATE_SQL = `UPDATE orders SET
     external_id = $2, customer = $3, phone = $4, goods = $5, weight_kg = $6, volume_m3 = $7, note = $8,
     pickup_place_id = $9, pickup_name = $10, pickup_address = $11,
     pickup_location = ST_SetSRID(ST_MakePoint($12::float8, $13::float8), 4326), pickup_from = $14, pickup_to = $15,
     dropoff_place_id = $16, dropoff_name = $17, dropoff_address = $18,
     dropoff_location = ST_SetSRID(ST_MakePoint($19::float8, $20::float8), 4326), dropoff_from = $21, dropoff_to = $22
   WHERE tenant_id = $1 AND id = $23::uuid
  RETURNING ${COLS}`;
const EVENT_SQL = `INSERT INTO order_events (tenant_id, order_id, kind, changes, actor_id, attempt, api_key_id, source)
  VALUES ($1, $2::uuid, $3, $4::jsonb, $5::uuid, $6, $7::uuid, CASE WHEN $7::uuid IS NULL THEN 'user' ELSE 'api' END)`;
const TRANSITION_SQL = `SELECT app.transition_order($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7::timestamptz, $8) AS result`;

// Хариу нь алдагдвал гадны систем дахин илгээнэ: дугааргүй бол захиалга давхардана.
const NO_EXTERNAL_ID = 'external_id: API түлхүүрээр илгээхэд заавал';

const PROOF_ACTION_SQL = `SELECT id::text AS id FROM delivery_proofs
   WHERE tenant_id = $1 AND order_id = $2::uuid AND action_id = $3::uuid`;

const StatusBody = z
  .strictObject({
    status: z.enum(['new', 'accepted', 'in_progress', 'delivered', 'failed', 'cancelled'], { error: 'status: буруу' }),
    reason: z.enum(FAIL_REASONS, { error: 'reason: буруу' }).nullish(),
    note: z.string().trim().min(1).max(1000, { error: 'note: 1000 тэмдэгтээс ихгүй' }).nullish(),
    action_id: z.guid({ error: 'action_id: UUID биш' }).nullish(),
    occurred_at: time('occurred_at').nullish(),
    proof: ProofBody.nullish(),
  })
  .refine((b) => b.proof == null || b.status === 'delivered', { error: 'proof: зөвхөн хүргэсэн гэж тэмдэглэхэд' })
  .refine((b) => (b.status === 'failed') === (b.reason != null), {
    error: 'reason: зөвхөн амжилтгүй болгоход, заавал',
  })
  .refine((b) => b.reason !== 'other' || b.note != null, { error: 'note: «Бусад» шалтгааныг тайлбарлана уу' });
const flag = z.enum(['true', 'false'], { error: 'true эсвэл false' }).transform((v) => v === 'true');
const ListQuery = z.object({
  status: z
    .string()
    .transform((v) => v.split(','))
    .pipe(z.array(z.enum(ORDER_STATUSES, { error: 'status: буруу' })).max(ORDER_STATUSES.length))
    .optional(),
  q: z.string().trim().max(200).optional(),
  external_id: z.string().max(128).optional(),
  due_from: time('due_from').optional(),
  due_to: time('due_to').optional(),
  missing_location: flag.default(false),
  after: z
    .string()
    .regex(/^\d{1,15}$/, { error: 'after: буруу cursor' })
    .optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

type StopCols<P extends string> = {
  [K in `${P}_place_id` | `${P}_name`]: string | null;
} & { [K in `${P}_from` | `${P}_to`]: Date | null } & { [K in `${P}_lat` | `${P}_lon`]: number | null };
type OrderRow = Omit<OrderData, 'pickup' | 'dropoff'> &
  StopCols<'pickup'> &
  StopCols<'dropoff'> & {
    id: string;
    number: number;
    status: OrderStatus;
    status_at: Date;
    attempt: number;
    pickup_address: string | null;
    dropoff_address: string;
    route: OrderRoute | null;
    created_at: Date;
    updated_at: Date;
  };
interface OrderRoute {
  id: string;
  date: string;
  unit_id: string;
  unit_name: string;
}
export interface OrderView extends OrderData {
  id: string;
  number: number;
  status: OrderStatus;
  status_at: string;
  attempt: number;
  route: OrderRoute | null;
  created_at: string;
  updated_at: string;
}
interface EventRow {
  id: number;
  kind: 'created' | 'edited' | 'status';
  from_status: OrderStatus | null;
  to_status: OrderStatus | null;
  attempt: number;
  reason: string | null;
  note: string | null;
  changes: Changes | null;
  source: string;
  actor: string | null;
  occurred_at: Date;
  recorded_at: Date;
}

const point = (lat: number | null, lon: number | null): Stop['location'] =>
  lat === null || lon === null ? null : { lat, lon };
const iso = (d: Date | null): string | null => d?.toISOString() ?? null;
const data = (r: OrderRow): OrderData => ({
  external_id: r.external_id,
  customer: r.customer,
  phone: r.phone,
  goods: r.goods,
  weight_kg: r.weight_kg,
  volume_m3: r.volume_m3,
  note: r.note,
  pickup:
    r.pickup_address === null
      ? null
      : {
          place_id: r.pickup_place_id,
          name: r.pickup_name,
          address: r.pickup_address,
          location: point(r.pickup_lat, r.pickup_lon),
          from: iso(r.pickup_from),
          to: iso(r.pickup_to),
        },
  dropoff: {
    place_id: r.dropoff_place_id,
    name: r.dropoff_name,
    address: r.dropoff_address,
    location: point(r.dropoff_lat, r.dropoff_lon),
    from: iso(r.dropoff_from),
    to: iso(r.dropoff_to),
  },
});
const view = (r: OrderRow): OrderView => ({
  id: r.id,
  number: r.number,
  status: r.status,
  status_at: r.status_at.toISOString(),
  attempt: r.attempt,
  ...data(r),
  route: r.route,
  created_at: r.created_at.toISOString(),
  updated_at: r.updated_at.toISOString(),
});
const stopArgs = (s: Stop | null): unknown[] => [
  s?.place_id ?? null,
  s?.name ?? null,
  s?.address ?? null,
  s?.location?.lon ?? null,
  s?.location?.lat ?? null,
  s?.from ?? null,
  s?.to ?? null,
];
const args = (tenantId: string, d: OrderData, last: string | null): unknown[] => [
  tenantId,
  d.external_id,
  d.customer,
  d.phone,
  d.goods,
  d.weight_kg,
  d.volume_m3,
  d.note,
  ...stopArgs(d.pickup),
  ...stopArgs(d.dropoff),
  last,
];

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function orderId(raw: string): string {
  const r = z.guid().safeParse(raw);
  if (!r.success) throw new BadRequestException('order_id: UUID биш');
  return r.data.toLowerCase();
}
const like = (q: string): string => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && 'code' in err && err.code === '23505';

async function loadPlaces(tx: TenantTx, tenantId: string, items: readonly OrderPatch[]): Promise<Map<string, PlaceCopy>> {
  const ids = placeIds(items);
  if (ids.length === 0) return new Map();
  return new Map((await tx.query<PlaceCopy>(PLACES_SQL, [tenantId, ids])).map((p) => [p.id, p]));
}

async function insert(tx: TenantTx, p: Principal, d: OrderData): Promise<OrderRow> {
  const [row] = await tx.query<OrderRow>(INSERT_SQL, args(p.tenantId, d, actorOf(p)));
  if (!row) throw new Error('захиалга үүссэнгүй');
  await tx.query(EVENT_SQL, [p.tenantId, row.id, 'created', null, actorOf(p), row.attempt, p.apiKey?.id ?? null]);
  return row;
}
async function save(tx: TenantTx, p: Principal, old: OrderRow, next: OrderData, changes: Changes): Promise<OrderRow> {
  const [row] = await tx.query<OrderRow>(UPDATE_SQL, args(p.tenantId, next, old.id));
  if (!row) throw new NotFoundException();
  await tx.query(EVENT_SQL, [p.tenantId, old.id, 'edited', JSON.stringify(changes), actorOf(p), old.attempt, p.apiKey?.id ?? null]);
  return row;
}

@NeedsModule('delivery')
@Controller('v1/orders')
export class OrdersController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ProofLocator) private readonly locator: ProofLocator,
  ) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('orders.manage')) throw new ForbiddenException();
  }

  @SupportView()
  @Get()
  @AllowApiKey('orders:read', reads('orders', (o: OrderView) => o.route?.unit_id))
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: OrderView[]; next_cursor: string | null; timezone: string }> {
    OrdersController.allow(p);
    const q = parse(ListQuery, query);
    const search = q.q === undefined || q.q === '' ? null : q.q.replace(/^№\s*/, '');
    const [rows, [tenant]] = await this.db.withTenant(p.tenantId, async (tx) => [
      await tx.query<OrderRow>(LIST_SQL, [
        p.tenantId,
        q.status ?? null,
        q.external_id ?? null,
        search,
        search === null ? null : like(search),
        q.due_from ?? null,
        q.due_to ?? null,
        q.missing_location,
        q.after ?? null,
        q.limit + 1,
        p.userId,
      ]),
      await tx.query<{ timezone: string }>(TZ_SQL, [p.tenantId]),
    ]);
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      data: page.map(view),
      next_cursor: rows.length > q.limit && last ? String(last.number) : null,
      timezone: tenant?.timezone ?? 'UTC',
    };
  }

  @SupportView()
  @Get('summary')
  @AllowApiKey('orders:read', reads('orders'))
  @Header('Cache-Control', 'no-store')
  async summary(@CurrentPrincipal() p: Principal): Promise<{ counts: Record<string, number>; missing_location: number }> {
    OrdersController.allow(p);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ status: OrderStatus; n: number; unmarked: number }>(SUMMARY_SQL, [p.tenantId, OPEN, p.userId]),
    );
    return {
      counts: Object.fromEntries(OPEN.map((s) => [s, rows.find((r) => r.status === s)?.n ?? 0])),
      missing_location: rows.reduce((n, r) => n + r.unmarked, 0),
    };
  }

  @SupportView()
  @Get(':order_id')
  @AllowApiKey('orders:read', reads('orders', (o: OrderView) => o.route?.unit_id))
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('order_id') raw: string): Promise<OrderView & { events: unknown[]; proofs: ProofView[] }> {
    OrdersController.allow(p);
    const id = orderId(raw);
    const [[row], events, proofs] = await this.db.withTenant(p.tenantId, async (tx) => [
      await tx.query<OrderRow>(GET_SQL, [p.tenantId, id, p.userId]),
      await tx.query<EventRow>(EVENTS_SQL, [p.tenantId, id, p.userId]),
      await listProofs(tx, p.tenantId, id),
    ]);
    if (!row) throw new NotFoundException();
    return {
      ...view(row),
      events: events.map((e) => ({
        ...e,
        // Ажилтны нэр гадны системд гарахгүй (ADR-0021 §6).
        actor: p.apiKey && e.source !== 'api' ? null : e.actor,
        occurred_at: e.occurred_at.toISOString(),
        recorded_at: e.recorded_at.toISOString(),
      })),
      proofs: p.apiKey ? proofs.map((x) => ({ ...x, actor: null })) : proofs,
    };
  }

  @Post()
  @AllowApiKey('orders:write')
  @HttpCode(201)
  async create(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<OrderView> {
    OrdersController.allow(p);
    const b = parse(CreateBody, body);
    if (p.apiKey && !b.external_id) throw new BadRequestException(NO_EXTERNAL_ID);
    try {
      const row = await this.db.withTenant(p.tenantId, async (tx) => {
        const places = await loadPlaces(tx, p.tenantId, [b]);
        const bad = unknownPlace(b, places);
        if (bad) throw new BadRequestException(bad);
        return insert(tx, p, build(b, places));
      });
      res.header('Location', `/v1/orders/${row.id}`);
      return view(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  /** `external_id`-аар шинэчилнэ, бусдыг үүсгэнэ. Бүгд эсвэл юу ч үгүй; `validate_only` бол юу ч бичихгүй. */
  @Post('batch')
  @AllowApiKey('orders:write')
  @HttpCode(200)
  async batch(
    @CurrentPrincipal() p: Principal,
    @Body() body: unknown,
  ): Promise<{ data: { result: 'created' | 'updated' | 'unchanged'; id: string | null; number: number | null }[] }> {
    OrdersController.allow(p);
    const env = parse(z.strictObject({ items: z.unknown(), validate_only: z.boolean().default(false) }), body);
    const items = parseBatch(CreateBody, { items: env.items }, undefined, MAX_ORDER_BATCH);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        const places = await loadPlaces(tx, p.tenantId, items);
        const known = new Map(
          (
            await tx.query<OrderRow>(LOCK_EXTERNAL_SQL, [
              p.tenantId,
              items.flatMap((b) => b.external_id ?? []),
              p.userId,
            ])
          ).map((r) => [r.external_id, r]),
        );
        const errors: BatchError[] = p.apiKey
          ? items.flatMap((b, index) => (b.external_id ? [] : [{ index, field: 'external_id', message: NO_EXTERNAL_ID }]))
          : [];
        const seen = new Set<string>();
        const plan = items.map((b, index) => {
          const bad = unknownPlace(b, places);
          if (bad) {
            errors.push({ index, field: bad.split(':')[0] ?? '', message: bad });
            return null;
          }
          if (b.external_id && seen.has(b.external_id)) {
            errors.push({ index, field: 'external_id', message: 'external_id: өөр мөрд давхардсан' });
            return null;
          }
          if (b.external_id) seen.add(b.external_id);
          const old = b.external_id ? known.get(b.external_id) : undefined;
          if (!old) return { old: null, next: build(b, places), changes: null };
          // Файлд байхгүй багана бүртгэлтэй утгыг арилгахгүй: зөвхөн өгсөн талбар солигдоно.
          const next = apply(data(old), b, places);
          const changes = diff(data(old), next);
          const block = changes && editBlock(old.status, changes);
          if (block) errors.push({ index, field: 'external_id', message: `№ ${String(old.number)}: ${block}` });
          return { old, next, changes };
        });
        rejectBatch(errors);
        const out: { result: 'created' | 'updated' | 'unchanged'; id: string | null; number: number | null }[] = [];
        for (const x of plan) {
          if (!x) continue;
          const result = !x.old ? 'created' : x.changes ? 'updated' : 'unchanged';
          let row = x.old;
          if (!env.validate_only) {
            if (!x.old) row = await insert(tx, p, x.next);
            else if (x.changes) row = await save(tx, p, x.old, x.next, x.changes);
          }
          out.push({ result, id: row?.id ?? null, number: row?.number ?? null });
        }
        return { data: out };
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Patch(':order_id')
  @AllowApiKey('orders:write')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('order_id') raw: string,
    @Body() body: unknown,
  ): Promise<OrderView> {
    OrdersController.allow(p);
    const id = orderId(raw);
    const b = parse(UpdateBody, body);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        const places = await loadPlaces(tx, p.tenantId, [b]);
        const [old] = await tx.query<OrderRow>(LOCK_SQL, [p.tenantId, id, p.userId]);
        if (!old) throw new NotFoundException();
        const bad = unknownPlace(b, places);
        if (bad) throw new BadRequestException(bad);
        const next = apply(data(old), b, places);
        const changes = diff(data(old), next);
        if (!changes) return view(old);
        const block = editBlock(old.status, changes);
        if (block) throw new ConflictException(block);
        return view(await save(tx, p, old, next, changes));
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('external_id: давхардсан');
      throw err;
    }
  }

  @Post(':order_id/status')
  @AllowApiKey('orders:write')
  @HttpCode(200)
  async setStatus(
    @CurrentPrincipal() p: Principal,
    @Param('order_id') raw: string,
    @Body() body: unknown,
  ): Promise<OrderView> {
    OrdersController.allow(p);
    const id = orderId(raw);
    const b = parse(StatusBody, body);
    if (p.apiKey && b.status !== 'cancelled') throw new ForbiddenException('API түлхүүрээр захиалгыг зөвхөн цуцална');
    if (b.occurred_at && Date.parse(b.occurred_at) > Date.now() + 120_000) {
      throw new BadRequestException('occurred_at: ирээдүйн цаг');
    }
    if (b.occurred_at && Date.parse(b.occurred_at) < Date.now() - MAX_ACTION_AGE_MS) {
      throw new BadRequestException('occurred_at: 30 хоногоос хуучин');
    }
    const at = b.occurred_at ? Date.parse(b.occurred_at) : Date.now();
    const location = b.proof ? await this.locator.find(p, id, b.proof.location, at) : null;
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(LOCK_ROUTE_SQL, [p.tenantId, id]);
        const [old] = await tx.query<OrderRow>(LOCK_SQL, [p.tenantId, id, p.userId]);
        if (!old) throw new NotFoundException();
        if (old.status === 'delivered' && b.status === 'new' && b.note == null) {
          throw new BadRequestException('note: хүргэснийг буцаах шалтгаанаа бичнэ үү');
        }
        const [r] = await tx.query<{ result: string }>(TRANSITION_SQL, [
          id,
          p.userId,
          b.status,
          b.reason ?? null,
          b.note ?? null,
          b.action_id ?? null,
          b.occurred_at ?? null,
          p.apiKey ? 'api' : 'user',
        ]);
        if (r?.result === 'not_found') throw new NotFoundException();
        if (r?.result === 'invalid' && p.apiKey && old.status === 'in_progress') {
          throw new ConflictException('Замд гарсан захиалгыг диспетчер цуцална');
        }
        if (r?.result === 'invalid') throw new ConflictException('Төлөв нь өөрчлөгдсөн байна. Шинэчилж үзнэ үү');
        // Давтан илгээсэн бол баталгаа нь эхний удаад хамт хадгалагдсан.
        if (b.proof && r?.result === 'ok') {
          await insertProof(tx, p, id, b.proof, { action: b.action_id ?? null, reason: null, location });
        }
        const [row] = await tx.query<OrderRow>(GET_SQL, [p.tenantId, id, p.userId]);
        if (!row) throw new NotFoundException();
        return view(row);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('action_id: өөр захиалгад ашигласан');
      throw err;
    }
  }

  /** Хүргэсэн захиалгад баталгаа нэмэх эсвэл залруулах: залруулга нь шинэ хувилбар, өмнөх нь үлдэнэ. */
  @Post(':order_id/proofs')
  @HttpCode(201)
  async addProof(@CurrentPrincipal() p: Principal, @Param('order_id') raw: string, @Body() body: unknown): Promise<ProofView> {
    OrdersController.allow(p);
    const id = orderId(raw);
    const { action_id, reason, ...b } = parse(ProofCreate, body);
    const found = await this.locator.find(p, id, b.location, null);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        const [order] = await tx.query<OrderRow>(LOCK_SQL, [p.tenantId, id, p.userId]);
        if (!order) throw new NotFoundException();
        const [done] = action_id ? await tx.query<{ id: string }>(PROOF_ACTION_SQL, [p.tenantId, id, action_id]) : [];
        let made = done?.id;
        if (made === undefined) {
          if (order.status !== 'delivered') throw new ConflictException('Зөвхөн хүргэсэн захиалгад баталгаа нэмнэ');
          const old = (await listProofs(tx, p.tenantId, id)).find((x) => x.current);
          if (old && reason == null) throw new BadRequestException('reason: яагаад зассанаа бичнэ үү');
          made = await insertProof(tx, p, id, b, {
            action: action_id ?? null,
            reason: old ? (reason ?? null) : null,
            // Залруулга оффисоос хийгддэг: хүргэсэн газар нь өмнөх хувилбарынх хэвээр.
            location: b.location ? found : (old?.location ?? found),
          });
        }
        const proof = (await listProofs(tx, p.tenantId, id)).find((x) => x.id === made);
        if (!proof) throw new Error('баталгаа олдсонгүй');
        return proof;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException('action_id: өөр захиалгад ашигласан');
      throw err;
    }
  }
}

const build = (b: z.infer<typeof CreateBody>, places: ReadonlyMap<string, PlaceCopy>): OrderData =>
  apply({ ...EMPTY, dropoff: { place_id: null, name: null, address: '', location: null, from: null, to: null } }, b, places);
