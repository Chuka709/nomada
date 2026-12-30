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
  Patch,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { applySettings, assertFound, type CopyView, Id, isSelected, lockUnits, NOTHING, readSettings, SELECTION, type Selection, UnitIds, type UnitSettings } from './unit-settings';

// OpenAPI `*UnitTemplate*` (M08): машины нэртэй загвар. Агуулга нь эх машины тухайн үеийн хуулбар; эх машин дараа өөрчлөгдөхөд загвар
// өөрчлөгдөхгүй. Машин бүрд сүүлд хэрэглэсэн хувилбарыг тэмдэглэж, засварыг хуучин хувилбартайд нь тараана.

const MAX_TEMPLATES = 100;
const Name = z.string().trim().min(1, { error: 'name: нэр оруулна уу' }).max(100, { error: 'name: 100 тэмдэгтээс ихгүй' });
const From = z.strictObject({ unit_id: Id, ...SELECTION }).refine(isSelected, { error: NOTHING });
const CreateBody = z.strictObject({ name: Name, from: From });
const Version = z.number().int().min(1);
const UpdateBody = z
  .strictObject({ version: Version, name: Name.optional(), from: From.optional() })
  .refine((b) => b.name !== undefined || b.from !== undefined, { error: 'name, from: өөрчлөлт алга' });
const ApplyBody = z.strictObject({ version: Version, unit_ids: UnitIds, validate_only: z.boolean().default(false) });

export interface UnitTemplate {
  id: string;
  name: string;
  version: number;
  content: UnitSettings;
  /** Энэ загварыг хэрэглэсэн, хэрэглэгчид харагдах машин; `units_outdated` нь хуучин хувилбартай. */
  units_total: number;
  units_outdated: number;
  updated_at: string;
}
export interface UnitTemplateDetail extends UnitTemplate {
  units: { unit_id: string; version: number }[];
}
interface Row extends Omit<UnitTemplate, 'updated_at'> {
  updated_at: Date;
}

const VISIBLE = `SELECT x.template_id, x.unit_id, x.version FROM unit_template_units x JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id
     WHERE x.tenant_id = $1 AND u.status <> 'deleted' AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($2))`;
const LIST_SQL = `WITH seen AS (${VISIBLE})
  SELECT t.id::text AS id, t.name, t.version, t.content, t.updated_at,
         count(s.unit_id)::int AS units_total, (count(*) FILTER (WHERE s.version < t.version))::int AS units_outdated
    FROM unit_templates t LEFT JOIN seen s ON s.template_id = t.id
   WHERE t.tenant_id = $1 AND ($3::uuid IS NULL OR t.id = $3)
   GROUP BY t.tenant_id, t.id ORDER BY lower(t.name), t.id`;
const UNITS_SQL = `SELECT s.unit_id::text AS unit_id, s.version FROM (${VISIBLE}) s WHERE s.template_id = $3 ORDER BY s.unit_id`;
const LOCK_LIST_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('unit_templates:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM unit_templates WHERE tenant_id = $1';
const INSERT_SQL = 'INSERT INTO unit_templates (tenant_id, name, content) VALUES ($1, $2, $3::jsonb) RETURNING id::text AS id, version';
const LOCK_SQL = 'SELECT version, content FROM unit_templates WHERE tenant_id = $1 AND id = $2 FOR UPDATE';
const UPDATE_SQL = `UPDATE unit_templates t SET name = coalesce($3, t.name), content = coalesce($4::jsonb, t.content),
         version = t.version + CASE WHEN $4::jsonb IS DISTINCT FROM t.content AND $4 IS NOT NULL THEN 1 ELSE 0 END
   WHERE t.tenant_id = $1 AND t.id = $2 RETURNING t.version`;
const DELETE_SQL = 'DELETE FROM unit_templates WHERE tenant_id = $1 AND id = $2 RETURNING id';
const LINK_SQL = `INSERT INTO unit_template_units (tenant_id, unit_id, template_id, version)
  SELECT $1, x, $2, $3 FROM unnest($4::uuid[]) x
  ON CONFLICT (tenant_id, unit_id) DO UPDATE SET template_id = EXCLUDED.template_id, version = EXCLUDED.version, applied_at = now()`;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function allowed(p: Principal): void {
  if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
}
function templateId(raw: string): string {
  const id = Id.safeParse(raw);
  if (!id.success) throw new BadRequestException('template_id: UUID биш');
  return id.data;
}

@Controller('v1/unit-templates')
export class UnitTemplatesController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: UnitTemplate[] }> {
    allowed(p);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<Row>(LIST_SQL, [p.tenantId, p.userId, null]));
    return { data: rows.map((r) => ({ ...r, updated_at: r.updated_at.toISOString() })) };
  }

  @SupportView()
  @Get(':template_id')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('template_id') raw: string): Promise<UnitTemplateDetail> {
    allowed(p);
    const id = templateId(raw);
    return this.db.withTenant(p.tenantId, (tx) => this.detail(tx, p, id));
  }

  @Post()
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<UnitTemplateDetail> {
    allowed(p);
    const b = parse(CreateBody, body);
    return this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        await tx.query(LOCK_LIST_SQL, [p.tenantId]);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_TEMPLATES) throw new ConflictException(`Загвар ${String(MAX_TEMPLATES)}-аас олон байж болохгүй`);
        const content = await this.snapshot(tx, p, b.from);
        const [row] = await tx.query<{ id: string; version: number }>(INSERT_SQL, [p.tenantId, b.name, JSON.stringify(content)]);
        if (!row) throw new Error('загвар үүссэнгүй');
        await tx.query(LINK_SQL, [p.tenantId, row.id, row.version, [b.from.unit_id]]);
        return this.detail(tx, p, row.id);
      }),
    );
  }

  @Patch(':template_id')
  async update(@CurrentPrincipal() p: Principal, @Param('template_id') raw: string, @Body() body: unknown): Promise<UnitTemplateDetail> {
    allowed(p);
    const id = templateId(raw);
    const b = parse(UpdateBody, body);
    return this.named(() =>
      this.db.withTenant(p.tenantId, async (tx) => {
        await this.lock(tx, p, id, b.version);
        const content = b.from ? await this.snapshot(tx, p, b.from) : null;
        const [row] = await tx.query<{ version: number }>(UPDATE_SQL, [p.tenantId, id, b.name ?? null, content && JSON.stringify(content)]);
        if (!row) throw new NotFoundException();
        if (b.from) await tx.query(LINK_SQL, [p.tenantId, id, row.version, [b.from.unit_id]]);
        return this.detail(tx, p, id);
      }),
    );
  }

  /** Машинуудын тохиргоо хэвээр үлдэнэ. */
  @Delete(':template_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('template_id') raw: string): Promise<void> {
    allowed(p);
    const id = templateId(raw);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query(DELETE_SQL, [p.tenantId, id]));
    if (rows.length === 0) throw new NotFoundException();
  }

  @Post(':template_id/apply')
  @HttpCode(200)
  async apply(@CurrentPrincipal() p: Principal, @Param('template_id') raw: string, @Body() body: unknown): Promise<CopyView> {
    allowed(p);
    const id = templateId(raw);
    const b = parse(ApplyBody, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const content = await this.lock(tx, p, id, b.version);
      const targets = await lockUnits(tx, p, b.unit_ids);
      assertFound(b.unit_ids.length, targets.length);
      const view = await applySettings(tx, p, content, targets, { write: !b.validate_only, stored: true });
      if (!b.validate_only) await tx.query(LINK_SQL, [p.tenantId, id, b.version, b.unit_ids]);
      return view;
    });
  }

  /** Загварыг эхэлж, машиныг дараа нь түгжинэ (бүх замд нэг дараалал). */
  private async lock(tx: TenantTx, p: Principal, id: string, version: number): Promise<UnitSettings> {
    const [row] = await tx.query<{ version: number; content: UnitSettings }>(LOCK_SQL, [p.tenantId, id]);
    if (!row) throw new NotFoundException();
    if (row.version !== version) throw new ConflictException('Загварыг өөр хүн өөрчилсөн байна. Хуудсыг шинэчлээд дахин оролдоно уу');
    return row.content;
  }

  private async snapshot(tx: TenantTx, p: Principal, from: Selection & { unit_id: string }): Promise<UnitSettings> {
    const [source] = await lockUnits(tx, p, [from.unit_id]);
    if (!source) throw new BadRequestException('unit_id: машин олдсонгүй эсвэл харах эрхгүй');
    return readSettings(tx, p, source, from);
  }

  private async detail(tx: TenantTx, p: Principal, id: string): Promise<UnitTemplateDetail> {
    const [row] = await tx.query<Row>(LIST_SQL, [p.tenantId, p.userId, id]);
    if (!row) throw new NotFoundException();
    const units = await tx.query<{ unit_id: string; version: number }>(UNITS_SQL, [p.tenantId, p.userId, id]);
    return { ...row, updated_at: row.updated_at.toISOString(), units };
  }

  private async named<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      const e = err as { code?: unknown; constraint?: unknown };
      if (e.code === '23505' && e.constraint === 'unit_templates_name_uq') throw new ConflictException('Ийм нэртэй загвар байна');
      throw err;
    }
  }
}
