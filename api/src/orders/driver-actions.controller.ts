import { Body, ConflictException, Controller, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import type { Problem, ReviewDetails } from '../driver-app/my-work.controller';
import { parse, pathId } from '../drivers/shared';
import type { OrderStatus } from './order-data';
import { insertProof, listProofs } from './proofs';

/** i18n-raw: захиалгын түүхэнд хадгалагдана, олон хэлтэй хүмүүс уншина (ADR-0032 §5). */
const STORED = {
  reopened: 'Жолоочийн сүлжээгүй үеийн үйлдлийг хүлээн авав',
  proof: 'Жолоочийн апп-аас ирсэн баталгаа',
} as const;

// OpenAPI `listDriverActions`, `resolveDriverAction` (ADR-0021 §3, ADR-0022 §5): сүлжээгүй хийгээд захиалгын одоогийн
// төлөвтэй зөрсөн хүргэлт. Диспетчер хүлээн авах, эсвэл хэрэгсэхгүй. Эрх `orders.manage`.

const COLS = `a.id::text AS id, a.kind, a.problem, a.details, a.occurred_at, a.recorded_at, a.driver_id::text AS driver_id,
         d.name AS driver, d.user_id::text AS driver_user, o.id::text AS order_id, o.number::float8 AS number, o.status, o.status_at,
         coalesce(o.dropoff_name, o.dropoff_address) AS address`;
const OPEN = `a.tenant_id = $1 AND a.result = 'review' AND a.resolution IS NULL
     AND (o.route_id IS NULL OR o.route_id IN (SELECT v.route_id FROM app.visible_route_ids($2::uuid) v))`;
const LIST_SQL = `SELECT ${COLS} FROM driver_actions a JOIN orders o ON o.tenant_id = a.tenant_id AND o.id = a.order_id
    LEFT JOIN drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id
   WHERE ${OPEN} ORDER BY a.recorded_at, a.id LIMIT 200`;
const ORDER_OF_SQL = `SELECT a.order_id::text AS "order" FROM driver_actions a JOIN orders o ON o.tenant_id = a.tenant_id AND o.id = a.order_id
   WHERE a.tenant_id = $1 AND a.result = 'review' AND a.id = $3::uuid
     AND (o.route_id IS NULL OR o.route_id IN (SELECT v.route_id FROM app.visible_route_ids($2::uuid) v))`;
const LOCK_ROUTE_SQL = `SELECT r.id FROM routes r
   WHERE r.tenant_id = $1 AND r.id = (SELECT o.route_id FROM orders o WHERE o.tenant_id = $1 AND o.id = $2::uuid)
   FOR UPDATE`;
const LOCK_SQL = `SELECT ${COLS} FROM driver_actions a JOIN orders o ON o.tenant_id = a.tenant_id AND o.id = a.order_id
    LEFT JOIN drivers d ON d.tenant_id = a.tenant_id AND d.id = a.driver_id
   WHERE ${OPEN} AND a.id = $3::uuid FOR UPDATE OF o, a`;
const TRANSITION_SQL = `SELECT app.transition_order($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7::timestamptz, $8) AS result`;
const DONE_SQL = `UPDATE driver_actions SET resolution = $3, resolved_at = now(), resolved_by = $4::uuid
   WHERE tenant_id = $1 AND id = $2::uuid`;
const ResolveBody = z.strictObject({ resolution: z.enum(['applied', 'dismissed'], { error: 'resolution: буруу' }) });

interface Row {
  id: string;
  kind: 'deliver' | 'fail';
  problem: Problem;
  details: ReviewDetails | null;
  occurred_at: Date;
  recorded_at: Date;
  driver_id: string | null;
  driver: string | null;
  driver_user: string | null;
  order_id: string;
  number: number;
  status: OrderStatus;
  status_at: Date;
  address: string;
}
export interface DriverActionView {
  id: string;
  kind: 'deliver' | 'fail';
  problem: Problem;
  driver: { id: string; name: string } | null;
  order: { id: string; number: number; address: string; status: OrderStatus; status_at: string };
  recipient: string | null;
  reason: string | null;
  note: string | null;
  photos: string[];
  signature: string | null;
  occurred_at: string;
  recorded_at: string;
}
const view = (r: Row): DriverActionView => ({
  id: r.id,
  kind: r.kind,
  problem: r.problem,
  driver: r.driver_id === null || r.driver === null ? null : { id: r.driver_id, name: r.driver },
  order: { id: r.order_id, number: r.number, address: r.address, status: r.status, status_at: r.status_at.toISOString() },
  recipient: r.details?.proof?.recipient ?? null,
  reason: r.details?.reason ?? null,
  note: r.details?.proof?.note ?? r.details?.note ?? null,
  photos: r.details?.proof?.photos ?? [],
  signature: r.details?.proof?.signature ?? null,
  occurred_at: r.occurred_at.toISOString(),
  recorded_at: r.recorded_at.toISOString(),
});

@NeedsModule('delivery')
@Controller('v1/driver-actions')
export class DriverActionsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('orders.manage')) throw new ForbiddenException();
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: DriverActionView[] }> {
    DriverActionsController.allow(p);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<Row>(LIST_SQL, [p.tenantId, p.userId]));
    return { data: rows.map(view) };
  }

  @Post(':action_id/resolve')
  @HttpCode(204)
  async resolve(@CurrentPrincipal() p: Principal, @Param('action_id') raw: string, @Body() body: unknown): Promise<void> {
    DriverActionsController.allow(p);
    const id = pathId(raw);
    const { resolution } = parse(ResolveBody, body);
    await this.db.withTenant(p.tenantId, async (tx) => {
      const [found] = await tx.query<{ order: string }>(ORDER_OF_SQL, [p.tenantId, p.userId, id]);
      if (!found) throw new NotFoundException();
      await tx.query(LOCK_ROUTE_SQL, [p.tenantId, found.order]);
      const [a] = await tx.query<Row>(LOCK_SQL, [p.tenantId, p.userId, id]);
      if (!a) throw new ConflictException('Өөр хүн аль хэдийн шийдсэн байна');
      if (resolution === 'applied') await apply(tx, p, a);
      await tx.query(DONE_SQL, [p.tenantId, id, resolution, p.userId]);
    });
  }
}

/** Жолоочийн үйлдлийг болсон цагаар нь хэрэгжүүлнэ. Төлөв нь зөрвөл эхлээд захиалгыг дахин нээнэ: түүхэнд хоёул үлдэнэ. */
async function apply(tx: TenantTx, p: Principal, a: Row): Promise<void> {
  const target = a.kind === 'deliver' ? 'delivered' : 'failed';
  const actor = a.driver_user ?? p.userId;
  const fail = a.kind === 'fail' ? a.details : null;
  const go = async (to: string, who: string, source: 'user' | 'device', note: string | null): Promise<boolean> => {
    const [r] = await tx.query<{ result: string }>(TRANSITION_SQL, [
      a.order_id, who, to, to === 'failed' ? (fail?.reason ?? 'other') : null, note,
      to === target ? a.id : null, to === target ? a.occurred_at.toISOString() : null, source,
    ]);
    return r?.result === 'ok';
  };
  if (a.status !== target && !(await go(target, actor, 'device', fail?.note ?? null))) {
    const reopened = await go('new', p.userId, 'user', STORED.reopened);
    if (!reopened || !(await go(target, actor, 'device', fail?.note ?? null))) {
      throw new ConflictException('Захиалгын төлөв өөрчлөгдсөн байна. Шинэчилж үзнэ үү');
    }
  }
  const proof = a.details?.proof;
  if (!proof) return;
  const old = (await listProofs(tx, p.tenantId, a.order_id)).some((x) => x.current);
  await insertProof(tx, { ...p, userId: actor }, a.order_id, proof, {
    action: a.id,
    reason: old ? STORED.proof : null,
    location: a.details?.location ?? null,
  });
}
