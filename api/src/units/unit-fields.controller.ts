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
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import type { Permission } from '../access/builtin-roles';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { CreateFieldBody, type FieldDef, fieldKey, MAX_FIELDS, UpdateFieldBody } from './custom-fields';

// OpenAPI `listUnitFields` / `createUnitField` / `reorderUnitFields` / `updateUnitField` / `deleteUnitField` (M06): машины нэмэлт
// талбарын тодорхойлолт. Унших — `positions.view` (маягт, жагсаалт харуулах), бичих — `units.configure`.

const COLS = 'key, label, type, options, position';
const LIST_SQL = `SELECT ${COLS} FROM unit_field_defs WHERE tenant_id = $1 ORDER BY position, key`;
const INSERT_SQL = `INSERT INTO unit_field_defs (tenant_id, key, label, type, options, position)
  VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLS}`;
const LOCK_SQL = `SELECT ${COLS} FROM unit_field_defs WHERE tenant_id = $1 AND key = $2 FOR UPDATE`;
const UPDATE_SQL = `UPDATE unit_field_defs SET label = $3, options = $4, position = $5
  WHERE tenant_id = $1 AND key = $2 RETURNING ${COLS}`;

// Дарааллыг нэг transaction-аар: keys[i] → position (i + 1) * 10. Бүх түлхүүрийг яг нэг удаа өгнө.
const ReorderBody = z.strictObject({
  keys: z
    .array(fieldKey)
    .min(1)
    .max(MAX_FIELDS)
    .refine((k) => new Set(k).size === k.length, { error: 'keys: давхардсан' }),
});
const REORDER_SQL = `UPDATE unit_field_defs d SET position = o.n * 10
  FROM unnest($2::text[]) WITH ORDINALITY AS o(key, n)
  WHERE d.tenant_id = $1 AND d.key = o.key`;

const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}

/** Тодорхойлолт (бүгд) — units-ийн PATCH-д утга шалгахад. */
export async function loadFieldDefs(tx: TenantTx, tenantId: string): Promise<FieldDef[]> {
  return tx.query<FieldDef>(LIST_SQL, [tenantId]);
}

@Controller('v1/unit-fields')
export class UnitFieldsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static need(p: Principal, perm: Permission): void {
    if (!p.permissions.includes(perm)) throw new ForbiddenException();
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: FieldDef[] }> {
    UnitFieldsController.need(p, 'positions.view');
    const data = await this.db.withTenant(p.tenantId, (tx) => loadFieldDefs(tx, p.tenantId));
    return { data };
  }

  @Post()
  @HttpCode(201)
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<FieldDef> {
    UnitFieldsController.need(p, 'units.configure');
    const b = parse(CreateFieldBody, body);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        // Хязгаар: зэрэгцээ үүсгэхэд давахаас tenant-ийн түгжээ.
        await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('unit_field_defs:' || $1, 0))`, [p.tenantId]);
        const [count] = await tx.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM unit_field_defs WHERE tenant_id = $1',
          [p.tenantId],
        );
        if ((count?.n ?? 0) >= MAX_FIELDS) {
          throw new ConflictException(`нэмэлт талбар ${String(MAX_FIELDS)}-аас олон байж болохгүй`);
        }
        const [row] = await tx.query<FieldDef>(INSERT_SQL, [
          p.tenantId,
          b.key,
          b.label,
          b.type,
          b.options ?? null,
          b.position ?? 0,
        ]);
        if (!row) throw new Error('INSERT RETURNING хоосон');
        return row;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException(`'${b.key}' түлхүүртэй талбар байна`);
      throw err;
    }
  }

  /** Дарааллыг бүхэлд нь солино (хагас өөрчлөгдөхгүй). Түлхүүрүүд одоогийн тодорхойлолттой яг таарах ёстой. */
  @Put('order')
  async reorder(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ data: FieldDef[] }> {
    UnitFieldsController.need(p, 'units.configure');
    const { keys } = parse(ReorderBody, body);
    const data = await this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('unit_field_defs:' || $1, 0))`, [p.tenantId]);
      const cur = await loadFieldDefs(tx, p.tenantId);
      const known = new Set(cur.map((d) => d.key));
      if (cur.length !== keys.length || keys.some((k) => !known.has(k))) {
        throw new ConflictException('Талбарын жагсаалт өөрчлөгдсөн байна. Хуудсыг шинэчилнэ үү');
      }
      await tx.query(REORDER_SQL, [p.tenantId, keys]);
      return loadFieldDefs(tx, p.tenantId);
    });
    return { data };
  }

  @Patch(':key')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('key') key: string,
    @Body() body: unknown,
  ): Promise<FieldDef> {
    UnitFieldsController.need(p, 'units.configure');
    const k = parse(fieldKey, key);
    const b = parse(UpdateFieldBody, body);
    const row = await this.db.withTenant(p.tenantId, async (tx) => {
      const [cur] = await tx.query<FieldDef>(LOCK_SQL, [p.tenantId, k]);
      if (!cur) return undefined;
      if (b.options !== undefined && cur.type !== 'select') {
        throw new BadRequestException('options: зөвхөн select төрөлд');
      }
      const [updated] = await tx.query<FieldDef>(UPDATE_SQL, [
        p.tenantId,
        k,
        b.label ?? cur.label,
        b.options ?? cur.options,
        b.position ?? cur.position,
      ]);
      return updated;
    });
    if (!row) throw new NotFoundException();
    return row;
  }

  /** Тодорхойлолтыг устгаж, тэр утгыг бүх машинаас арилгана (нэг transaction). */
  @Delete(':key')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('key') key: string): Promise<void> {
    UnitFieldsController.need(p, 'units.configure');
    const k = parse(fieldKey, key);
    const deleted = await this.db.withTenant(p.tenantId, async (tx) => {
      const rows = await tx.query('DELETE FROM unit_field_defs WHERE tenant_id = $1 AND key = $2 RETURNING 1', [
        p.tenantId,
        k,
      ]);
      if (rows.length === 0) return false;
      await tx.query(
        `UPDATE units SET custom_fields = custom_fields - $2::text WHERE tenant_id = $1 AND custom_fields ? $2::text`,
        [p.tenantId, k],
      );
      return true;
    });
    if (!deleted) throw new NotFoundException();
  }
}
