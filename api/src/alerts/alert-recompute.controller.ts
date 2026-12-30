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
  NotFoundException,
  Param,
  Post,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { loadEditable } from './alert-rules.controller';
import { Uuid } from './rule-schema';

// OpenAPI `startAlertRecompute`, `getAlertRecompute`, `cancelAlertRecompute` (M02): дүрмийг өнгөрсөн хугацаанд дахин
// тооцох. Мөр нэмнэ, `reports` процесс ажиллуулна. Эрх — дүрмийг засах эрх ба `positions.view`.

const MAX_DAYS = 31;
/** 500 машин × 31 хоног ~10 минут; түүнээс их бол хоногоо цөөлнө. */
export const MAX_UNIT_DAYS = 15_500;
/** Сүүлийн цэгүүд хараахан хадгалагдаагүй байж болно, шинэ анхааруулгыг stream өөрөө гаргана. */
const SETTLE = '10 minutes';

const Body_ = z.strictObject({
  version: z.number({ error: 'version: тоо' }).int().min(1),
  days: z.number({ error: 'days: тоо' }).int({ error: 'days: бүхэл тоо' }).min(1, 'days: 1-ээс багагүй').max(MAX_DAYS, `days: ${String(MAX_DAYS)}-ээс ихгүй`),
});

// Дүрмийн хүрээ бүхэлдээ хэрэглэгчид харагдахыг loadEditable шалгасан.
const UNITS_SQL = `WITH RECURSIVE g AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = ANY($3::uuid[])
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1
  )
  SELECT count(*)::int AS n FROM units u
   WHERE u.tenant_id = $1 AND u.status <> 'deleted' AND ($4::boolean OR u.id = ANY($2::uuid[]) OR EXISTS (
           SELECT 1 FROM unit_group_members m JOIN g ON g.id = m.group_id WHERE m.tenant_id = $1 AND m.unit_id = u.id))`;
const INSERT_SQL = `INSERT INTO alert_recomputes (tenant_id, rule_id, rule_version, from_at, to_at, created_by)
  VALUES ($1, $2::uuid, $3, now() - interval '${SETTLE}' - make_interval(days => $4), now() - interval '${SETTLE}', $5::uuid)
  ON CONFLICT (tenant_id) WHERE status IN ('queued', 'running') DO NOTHING RETURNING id`;
const LAST_SQL = `SELECT r.id::text AS id, r.rule_version, r.from_at, r.to_at, r.status, r.units_total, r.units_done, r.added, r.removed,
    r.changed, r.kept, r.error, r.created_at, r.finished_at
   FROM alert_recomputes r WHERE r.tenant_id = $1 AND r.rule_id = $2::uuid ORDER BY r.created_at DESC, r.id LIMIT 1`;
const CANCEL_SQL = `UPDATE alert_recomputes SET status = 'cancelled', finished_at = now()
   WHERE tenant_id = $1 AND rule_id = $2::uuid AND status IN ('queued', 'running') RETURNING 1`;

interface Row {
  id: string;
  rule_version: number;
  from_at: Date;
  to_at: Date;
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  units_total: number;
  units_done: number;
  added: number;
  removed: number;
  changed: number;
  kept: number;
  error: string | null;
  created_at: Date;
  finished_at: Date | null;
}
export type RecomputeView = Omit<Row, 'from_at' | 'to_at' | 'created_at' | 'finished_at'> & {
  from: string;
  to: string;
  created_at: string;
  finished_at: string | null;
};
const view = ({ from_at, to_at, created_at, finished_at, ...r }: Row): RecomputeView => ({
  ...r,
  from: from_at.toISOString(),
  to: to_at.toISOString(),
  created_at: created_at.toISOString(),
  finished_at: finished_at?.toISOString() ?? null,
});

function access(p: Principal, raw: string): string {
  if (!p.permissions.includes('geofences.edit') || !p.permissions.includes('positions.view')) throw new ForbiddenException();
  const r = Uuid.safeParse(raw);
  if (!r.success) throw new BadRequestException('rule_id: UUID биш');
  return r.data;
}

@NeedsModule('alerts')
@Controller('v1/alert-rules/:rule_id/recompute')
export class AlertRecomputeController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Post()
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  async start(@CurrentPrincipal() p: Principal, @Param('rule_id') raw: string, @Body() body: unknown): Promise<RecomputeView> {
    const id = access(p, raw);
    const b = Body_.safeParse(body);
    if (!b.success) throw new BadRequestException(b.error.issues.map((i) => i.message).join('; '));
    const { version, days } = b.data;
    return this.db.withTenant(p.tenantId, async (tx) => {
      const rule = await loadEditable(tx, p, id);
      if (rule.version !== version) {
        throw new ConflictException('Дүрмийг өөр хүн өөрчилсөн байна. Хуудсыг шинэчлээд дахин оролдоно уу');
      }
      if (!rule.enabled) throw new ConflictException('Дүрэм унтраалттай байна. Асаагаад дахин оролдоно уу');
      const [u] = await tx.query<{ n: number }>(UNITS_SQL, [p.tenantId, rule.unit_ids, rule.group_ids, rule.all_units]);
      const units = u?.n ?? 0;
      if (units === 0) throw new UnprocessableEntityException('Дүрэмд хамаарах машин алга');
      if (units * days > MAX_UNIT_DAYS) {
        const max = Math.floor(MAX_UNIT_DAYS / units);
        throw new UnprocessableEntityException(
          max > 0
            ? `${String(units)} машинд ${String(max)} хүртэл хоног дахин тооцож болно`
            : `Дүрэмд ${String(units)} машин хамаарч байна. ${String(MAX_UNIT_DAYS)}-аас олон бол дахин тооцох боломжгүй`,
        );
      }
      const added = await tx.query(INSERT_SQL, [p.tenantId, id, version, days, p.userId]);
      if (added.length === 0) throw new ConflictException('Өөр дүрмийг дахин тооцож байна. Дууссаны дараа оролдоно уу');
      const [row] = await tx.query<Row>(LAST_SQL, [p.tenantId, id]);
      if (!row) throw new Error('дахин тооцоо бүртгэгдсэнгүй');
      return view(row);
    });
  }

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async last(@CurrentPrincipal() p: Principal, @Param('rule_id') raw: string): Promise<{ data: RecomputeView | null }> {
    const id = access(p, raw);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await loadEditable(tx, p, id);
      const [row] = await tx.query<Row>(LAST_SQL, [p.tenantId, id]);
      return { data: row ? view(row) : null };
    });
  }

  /** Зогсоохоос өмнө шинэчилсэн машинуудын анхааруулга хэвээр үлдэнэ. */
  @Delete()
  @HttpCode(204)
  async cancel(@CurrentPrincipal() p: Principal, @Param('rule_id') raw: string): Promise<void> {
    const id = access(p, raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await loadEditable(tx, p, id);
      if ((await tx.query(CANCEL_SQL, [p.tenantId, id])).length === 0) throw new NotFoundException('Явагдаж буй дахин тооцоо алга');
    });
  }
}
