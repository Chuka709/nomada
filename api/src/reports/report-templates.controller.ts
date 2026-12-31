import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject,
  NotFoundException, Param, Post, Put,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { Selection } from './order';
import type { TableKey } from './tables';

// OpenAPI `listReportTemplates` … `deleteReportTemplate` (M03). Эрх — `reports.view`; загвар байгууллагын бүх хүнд
// харагдана, өөрчлөхийг зохиогч эсвэл `users.manage`. Машин, геозоны id-г шалгахгүй: тайлан захиалахад ACL-ээр шүүнэ.

export const MAX_TEMPLATES = 200;
const COLS = `t.id::text AS id, t.name, t.period, t.tables, t.scope, t.options, t.created_by::text AS created_by,
    u.display_name AS author, t.updated_at`;
const FROM = 'FROM report_templates t LEFT JOIN users u ON u.tenant_id = t.tenant_id AND u.id = t.created_by';
const LIST_SQL = `SELECT ${COLS} ${FROM} WHERE t.tenant_id = $1 ORDER BY lower(t.name), t.id`;
const GET_SQL = `SELECT ${COLS} ${FROM} WHERE t.tenant_id = $1 AND t.id = $2::uuid`;
const LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('report_templates:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM report_templates WHERE tenant_id = $1';
const INSERT_SQL = `INSERT INTO report_templates (tenant_id, name, period, tables, scope, options, created_by)
  VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7) RETURNING id::text AS id`;
// Эрхгүй хүнд 0 мөр: байгаа эсэхийг дараа нь ялгана (404 эсвэл 403).
const MINE = '(created_by = $3::uuid OR $4)';
const UPDATE_SQL = `UPDATE report_templates SET name = $5, period = $6, tables = $7, scope = $8::jsonb, options = $9::jsonb
   WHERE tenant_id = $1 AND id = $2::uuid AND ${MINE} RETURNING 1`;
const DELETE_SQL = `DELETE FROM report_templates WHERE tenant_id = $1 AND id = $2::uuid AND ${MINE} RETURNING 1`;

const TemplateBody = Selection.extend({
  name: z.string().trim().min(1, { error: 'name: хоосон байж болохгүй' }).max(100),
  period: z.enum(['yesterday', 'today', 'week', 'month', 'last_month'], { error: 'period: танигдаагүй хугацаа' }),
});
interface TemplateRow {
  id: string;
  name: string;
  period: string;
  tables: TableKey[];
  scope: { all: boolean; unit_ids: string[]; group_ids: string[] };
  /** Хуучин загварт түлшний сонголт байхгүй. */
  options: { speed_limit_kmh: number; geofence_ids: string[]; idle_fuel_lph?: number | null; fuel_price?: number | null };
  created_by: string | null;
  author: string | null;
  updated_at: Date;
}
export interface TemplateView extends Omit<TemplateRow, 'options' | 'created_by' | 'updated_at'> {
  speed_limit_kmh: number;
  idle_fuel_lph: number | null;
  fuel_price: number | null;
  geofence_ids: string[];
  can_edit: boolean;
  updated_at: string;
}
const manages = (p: Principal): boolean => p.permissions.includes('users.manage');
const view = (r: TemplateRow, p: Principal): TemplateView => ({
  id: r.id,
  name: r.name,
  period: r.period,
  tables: r.tables,
  scope: r.scope,
  speed_limit_kmh: r.options.speed_limit_kmh,
  idle_fuel_lph: r.options.idle_fuel_lph ?? null,
  fuel_price: r.options.fuel_price ?? null,
  geofence_ids: r.options.geofence_ids,
  author: r.author,
  can_edit: r.created_by === p.userId || manages(p),
  updated_at: r.updated_at.toISOString(),
});
function parse(input: unknown): z.infer<typeof TemplateBody> {
  const r = TemplateBody.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function templateId(raw: string): string {
  const id = z.uuid().safeParse(raw);
  if (!id.success) throw new BadRequestException('template_id: UUID биш');
  return id.data;
}
const values = (b: z.infer<typeof TemplateBody>): unknown[] => [
  b.name, b.period, b.tables, JSON.stringify(b.scope),
  JSON.stringify({ speed_limit_kmh: b.speed_limit_kmh, idle_fuel_lph: b.idle_fuel_lph, fuel_price: b.fuel_price, geofence_ids: b.geofence_ids }),
];

@NeedsModule('reports')
@Controller('v1/reports/templates')
export class ReportTemplatesController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('reports.view')) throw new ForbiddenException();
  }

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: TemplateView[] }> {
    ReportTemplatesController.allow(p);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<TemplateRow>(LIST_SQL, [p.tenantId]));
    return { data: rows.map((r) => view(r, p)) };
  }

  @Post()
  @HttpCode(201)
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<TemplateView> {
    ReportTemplatesController.allow(p);
    const b = parse(body);
    return this.named(async (tx) => {
      await tx.query(LOCK_SQL, [p.tenantId]);
      const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
      if ((c?.n ?? 0) >= MAX_TEMPLATES) throw new ConflictException(`Загвар ${String(MAX_TEMPLATES)}-аас олон байж болохгүй`);
      const [row] = await tx.query<{ id: string }>(INSERT_SQL, [p.tenantId, ...values(b), p.userId]);
      if (!row) throw new Error('загвар үүссэнгүй');
      return this.load(tx, p, row.id);
    }, p);
  }

  @Put(':template_id')
  async update(@CurrentPrincipal() p: Principal, @Param('template_id') raw: string, @Body() body: unknown): Promise<TemplateView> {
    ReportTemplatesController.allow(p);
    const id = templateId(raw);
    const b = parse(body);
    return this.named(async (tx) => {
      const rows = await tx.query(UPDATE_SQL, [p.tenantId, id, p.userId, manages(p), ...values(b)]);
      const saved = await this.load(tx, p, id);
      if (rows.length === 0) throw new ForbiddenException('Загварыг зохиогч эсвэл админ өөрчилнө');
      return saved;
    }, p);
  }

  @Delete(':template_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('template_id') raw: string): Promise<void> {
    ReportTemplatesController.allow(p);
    const id = templateId(raw);
    await this.named(async (tx) => {
      const rows = await tx.query(DELETE_SQL, [p.tenantId, id, p.userId, manages(p)]);
      if (rows.length > 0) return;
      await this.load(tx, p, id);
      throw new ForbiddenException('Загварыг зохиогч эсвэл админ устгана');
    }, p);
  }

  private async load(tx: TenantTx, p: Principal, id: string): Promise<TemplateView> {
    const [row] = await tx.query<TemplateRow>(GET_SQL, [p.tenantId, id]);
    if (!row) throw new NotFoundException();
    return view(row, p);
  }
  private async named<T>(run: (tx: TenantTx) => Promise<T>, p: Principal): Promise<T> {
    try {
      return await this.db.withTenant(p.tenantId, run);
    } catch (err) {
      const code = (err as { code?: unknown } | null)?.code;
      if (code === '23505') throw new ConflictException('Ийм нэртэй загвар байна');
      // 23001 — PostgreSQL 18-аас.
      if (code === '23503' || code === '23001') throw new ConflictException('Энэ загвараар хуваарьт тайлан илгээдэг. Эхлээд хуваарийг нь устгана уу');
      throw err;
    }
  }
}
