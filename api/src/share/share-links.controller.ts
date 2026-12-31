import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException,
  Param, Post, Query,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { newInvite } from '../driver-app/invite';
import { parse, pathId } from '../drivers/shared';
import { WORKS } from './share-sql';

// OpenAPI `listShareLinks`, `createShareLink`, `revokeShareLink` (M07, ADR-0054): байршил хуваалцах холбоос удирдах.
// Эрх `orders.manage` ба `positions.view`; зөвхөн харагддаг машин, захиалгынх.

export const MAX_ACTIVE = 500;
const MAX_HOURS = 30 * 24;
/** Дууссан, цуцалсныг ийм хугацаанд жагсаана; түүнээс хойш үйлдлийн бүртгэлд л үлдэнэ. */
const ENDED_DAYS = 30;

interface Row {
  id: string;
  title: string;
  unit: { id: string; name: string } | null;
  order: { id: string; number: number } | null;
  state: 'active' | 'paused' | 'expired' | 'revoked';
  created_by: string;
  created_at: Date;
  expires_at: Date;
  opened_at: Date | null;
}
export type ShareLink = Omit<Row, 'created_at' | 'expires_at' | 'opened_at'> & { created_at: string; expires_at: string; opened_at: string | null };
const view = (r: Row): ShareLink => ({
  id: r.id, title: r.title, unit: r.unit, order: r.order, state: r.state, created_by: r.created_by,
  created_at: r.created_at.toISOString(), expires_at: r.expires_at.toISOString(), opened_at: r.opened_at?.toISOString() ?? null,
});

const COLS = `l.id::text AS id, l.title, l.created_at, l.expires_at, l.opened_at, c.display_name AS created_by,
    CASE WHEN un.id IS NOT NULL THEN jsonb_build_object('id', un.id, 'name', un.name) END AS unit,
    CASE WHEN o.id IS NOT NULL THEN jsonb_build_object('id', o.id, 'number', o.number) END AS "order",
    CASE WHEN l.revoked_at IS NOT NULL THEN 'revoked' WHEN l.expires_at <= now() THEN 'expired' WHEN NOT ${WORKS} THEN 'paused' ELSE 'active' END AS state`;
const SEEN = `share_links l
    JOIN users c ON c.tenant_id = l.tenant_id AND c.id = l.created_by
    LEFT JOIN units un ON un.tenant_id = l.tenant_id AND un.id = l.unit_id
    LEFT JOIN orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
   WHERE l.tenant_id = $1
     AND (l.unit_id IS NULL OR l.unit_id IN (SELECT v.unit_id FROM app.visible_unit_ids($2) v))
     AND (l.order_id IS NULL OR o.route_id IS NULL OR o.route_id IN (SELECT v.route_id FROM app.visible_route_ids($2) v))`;
const LIST_SQL = `SELECT ${COLS} FROM ${SEEN}
     AND ($3::uuid IS NULL OR l.unit_id = $3::uuid) AND ($4::uuid IS NULL OR l.order_id = $4::uuid)
     AND (l.revoked_at IS NULL AND l.expires_at > now()) = $5::boolean
     AND ($5::boolean OR least(l.revoked_at, l.expires_at) > now() - interval '${String(ENDED_DAYS)} days')
     AND ($6::uuid IS NULL OR (l.created_at, l.id) < (SELECT a.created_at, a.id FROM share_links a WHERE a.tenant_id = $1 AND a.id = $6::uuid))
   ORDER BY l.created_at DESC, l.id DESC LIMIT $7`;
const GET_SQL = `SELECT ${COLS} FROM ${SEEN} AND l.id = $3::uuid`;
const UNIT_SQL = `SELECT 1 FROM app.visible_unit_ids($1) WHERE unit_id = $2::uuid`;
const ORDER_SQL = `SELECT status FROM orders WHERE tenant_id = $1 AND id = $3::uuid
     AND (route_id IS NULL OR route_id IN (SELECT v.route_id FROM app.visible_route_ids($2) v))`;
// Зэрэг үүсгэхэд хязгаар давахгүй.
const LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('share_links:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM share_links WHERE tenant_id = $1 AND revoked_at IS NULL AND expires_at > now()';
const INSERT_SQL = `INSERT INTO share_links (tenant_id, unit_id, order_id, title, token_hash, created_by, expires_at)
  VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6::uuid, now() + make_interval(hours => $7::int)) RETURNING id::text AS id`;
const REVOKE_SQL = 'UPDATE share_links SET revoked_at = now() WHERE tenant_id = $1 AND id = $2::uuid AND revoked_at IS NULL';

const HOURS = `hours: 1–${String(MAX_HOURS)} хүртэлх бүхэл тоо`;
const CreateBody = z
  .strictObject({
    unit_id: z.uuid('unit_id: UUID биш').nullish(),
    order_id: z.uuid('order_id: UUID биш').nullish(),
    title: z.string('title: нэр оруулна уу').trim().min(1, 'title: нэр оруулна уу').max(100, 'title: 100 тэмдэгтээс урт'),
    hours: z.int(HOURS).min(1, HOURS).max(MAX_HOURS, HOURS),
  })
  .refine((b) => (b.unit_id == null) !== (b.order_id == null), 'Машин эсвэл захиалгын аль нэгийг сонгоно уу');
const ListQuery = z.object({
  unit_id: z.uuid('unit_id: UUID биш').optional(),
  order_id: z.uuid('order_id: UUID биш').optional(),
  state: z.enum(['active', 'ended'], 'state: үл мэдэгдэх төлөв').default('active'),
  after: z.uuid('after: буруу cursor').optional(),
  limit: z.coerce.number('limit: тоо биш').int('limit: бүхэл тоо биш').min(1, 'limit: 1–200').max(200, 'limit: 1–200').default(50),
});
const need = (p: Principal): void => {
  if (!p.permissions.includes('orders.manage') || !p.permissions.includes('positions.view')) throw new ForbiddenException();
};

@Controller('v1/share-links')
@NeedsModule('delivery')
export class ShareLinksController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: ShareLink[]; next_cursor: string | null }> {
    need(p);
    const q = parse(ListQuery, query);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row>(LIST_SQL, [p.tenantId, p.userId, q.unit_id ?? null, q.order_id ?? null, q.state === 'active', q.after ?? null, q.limit + 1]),
    );
    const page = rows.slice(0, q.limit);
    return { data: page.map(view), next_cursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
  }

  /** `token` зөвхөн энэ хариунд: санд hash нь л үлдэнэ. */
  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<ShareLink & { token: string }> {
    need(p);
    const b = parse(CreateBody, body);
    const { token, hash } = newInvite(p.tenantId, 'shr');
    return this.db.withTenant(p.tenantId, async (tx) => {
      if (b.unit_id && (await tx.query(UNIT_SQL, [p.userId, b.unit_id])).length === 0) throw new NotFoundException();
      if (b.order_id) {
        const [o] = await tx.query<{ status: string }>(ORDER_SQL, [p.tenantId, p.userId, b.order_id]);
        if (!o) throw new NotFoundException();
        if (['delivered', 'cancelled'].includes(o.status)) throw new ConflictException('Дууссан захиалгыг хуваалцах боломжгүй');
      }
      await tx.query(LOCK_SQL, [p.tenantId]);
      const [n] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
      if ((n?.n ?? 0) >= MAX_ACTIVE) throw new ConflictException(`Идэвхтэй холбоос ${String(MAX_ACTIVE)} хүрсэн. Хэрэггүйг нь цуцална уу`);
      const [made] = await tx.query<{ id: string }>(INSERT_SQL, [p.tenantId, b.unit_id ?? null, b.order_id ?? null, b.title, hash, p.userId, b.hours]);
      const [row] = await tx.query<Row>(GET_SQL, [p.tenantId, p.userId, made?.id]);
      if (!row) throw new BadRequestException();
      return { ...view(row), token };
    });
  }

  /** Шууд хүчингүй болно, сэргээхгүй. Давтан дуудахад ч 204. */
  @Delete(':link_id')
  @HttpCode(204)
  async revoke(@CurrentPrincipal() p: Principal, @Param('link_id') raw: string): Promise<void> {
    need(p);
    const id = pathId(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      if ((await tx.query(GET_SQL, [p.tenantId, p.userId, id])).length === 0) throw new NotFoundException();
      await tx.query(REVOKE_SQL, [p.tenantId, id]);
    });
  }
}
