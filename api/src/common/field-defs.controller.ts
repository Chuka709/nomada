import {
  BadRequestException,
  Body,
  ConflictException,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import type { Permission } from '../access/builtin-roles';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { CreateFieldBody, type FieldDef, fieldKey, MAX_FIELDS, UpdateFieldBody } from './custom-fields';

// Нэмэлт талбарын тодорхойлолтын CRUD — машин (`/v1/unit-fields`), цэг (`/v1/place-fields`),
// жолоочид (`/v1/driver-fields`) нийтлэг. Дэд класс нь
// зам, хүснэгт, эрхээ өгнө. Унших — `positions.view` (маягт, жагсаалт харуулах), бичих — `spec.edit`.

export interface FieldDefsSpec {
  defs: 'unit_field_defs' | 'place_field_defs' | 'driver_field_defs';
  /** `custom_fields` баганатай хүснэгт — талбар устгахад утгыг арилгана. */
  values: 'units' | 'places' | 'drivers';
  edit: Permission;
}

const COLS = 'key, label, type, options, position';
/** Хүснэгтийн нэр зөвхөн `FieldDefsSpec`-ийн тогтмолуудаас — хэрэглэгчийн оролт SQL-д орохгүй. */
const sqlOf = ({ defs, values }: FieldDefsSpec) => ({
  tenantLock: `SELECT pg_advisory_xact_lock(hashtextextended('${defs}:' || $1, 0))`,
  count: `SELECT count(*)::int AS n FROM ${defs} WHERE tenant_id = $1`,
  list: `SELECT ${COLS} FROM ${defs} WHERE tenant_id = $1 ORDER BY position, key`,
  listShared: `SELECT ${COLS} FROM ${defs} WHERE tenant_id = $1 ORDER BY position, key FOR SHARE`,
  insert: `INSERT INTO ${defs} (tenant_id, key, label, type, options, position)
    VALUES ($1, $2, $3, $4, $5, $6) RETURNING ${COLS}`,
  lock: `SELECT ${COLS} FROM ${defs} WHERE tenant_id = $1 AND key = $2 FOR UPDATE`,
  update: `UPDATE ${defs} SET label = $3, options = $4, position = $5
    WHERE tenant_id = $1 AND key = $2 RETURNING ${COLS}`,
  reorder: `UPDATE ${defs} d SET position = o.n * 10
    FROM unnest($2::text[]) WITH ORDINALITY AS o(key, n)
    WHERE d.tenant_id = $1 AND d.key = o.key`,
  remove: `DELETE FROM ${defs} WHERE tenant_id = $1 AND key = $2 RETURNING 1`,
  clear: `UPDATE ${values} SET custom_fields = custom_fields - $2::text
    WHERE tenant_id = $1 AND custom_fields ? $2::text`,
});

export const UNIT_FIELDS: FieldDefsSpec = { defs: 'unit_field_defs', values: 'units', edit: 'units.configure' };
export const PLACE_FIELDS: FieldDefsSpec = { defs: 'place_field_defs', values: 'places', edit: 'geofences.edit' };
export const DRIVER_FIELDS: FieldDefsSpec = { defs: 'driver_field_defs', values: 'drivers', edit: 'drivers.manage' };

// Дарааллыг нэг transaction-аар: keys[i] → position (i + 1) * 10. Бүх түлхүүрийг яг нэг удаа өгнө.
const ReorderBody = z.strictObject({
  keys: z
    .array(fieldKey)
    .min(1)
    .max(MAX_FIELDS)
    .refine((k) => new Set(k).size === k.length, { error: 'keys: давхардсан' }),
});

const isUniqueViolation = (err: unknown): boolean =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}

/**
 * Утга бичихийн өмнөх тодорхойлолт. `FOR SHARE`: зэрэг устгаж буй талбар энэ transaction-ыг хүлээгээд, дараа нь шинэ
 * утгыг ч арилгана — тодорхойлолтгүй утга үлдэхгүй.
 */
export async function fieldDefsForWrite(tx: TenantTx, tenantId: string, spec: FieldDefsSpec): Promise<FieldDef[]> {
  const q = sqlOf(spec).listShared;
  return tx.query<FieldDef>(q, [tenantId]);
}

export abstract class FieldDefsController {
  private readonly sql: ReturnType<typeof sqlOf>;

  protected constructor(
    private readonly db: DatabaseService,
    private readonly spec: FieldDefsSpec,
  ) {
    this.sql = sqlOf(spec);
  }

  private static need(p: Principal, perm: Permission): void {
    if (!p.permissions.includes(perm)) throw new ForbiddenException();
  }

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: FieldDef[] }> {
    FieldDefsController.need(p, 'positions.view');
    const data = await this.db.withTenant(p.tenantId, (tx) => tx.query<FieldDef>(this.sql.list, [p.tenantId]));
    return { data };
  }

  @Post()
  @HttpCode(201)
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<FieldDef> {
    FieldDefsController.need(p, this.spec.edit);
    const b = parse(CreateFieldBody, body);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        // Хязгаар: зэрэгцээ үүсгэхэд давахаас tenant-ийн түгжээ.
        await tx.query(this.sql.tenantLock, [p.tenantId]);
        const [count] = await tx.query<{ n: number }>(this.sql.count, [p.tenantId]);
        if ((count?.n ?? 0) >= MAX_FIELDS) {
          throw new ConflictException(`нэмэлт талбар ${String(MAX_FIELDS)}-аас олон байж болохгүй`);
        }
        const [row] = await tx.query<FieldDef>(this.sql.insert, [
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
    FieldDefsController.need(p, this.spec.edit);
    const { keys } = parse(ReorderBody, body);
    const data = await this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(this.sql.tenantLock, [p.tenantId]);
      const cur = await tx.query<FieldDef>(this.sql.list, [p.tenantId]);
      const known = new Set(cur.map((d) => d.key));
      if (cur.length !== keys.length || keys.some((k) => !known.has(k))) {
        throw new ConflictException('Талбарын жагсаалт өөрчлөгдсөн байна. Хуудсыг шинэчилнэ үү');
      }
      await tx.query(this.sql.reorder, [p.tenantId, keys]);
      return tx.query<FieldDef>(this.sql.list, [p.tenantId]);
    });
    return { data };
  }

  @Patch(':key')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('key') key: string,
    @Body() body: unknown,
  ): Promise<FieldDef> {
    FieldDefsController.need(p, this.spec.edit);
    const k = parse(fieldKey, key);
    const b = parse(UpdateFieldBody, body);
    const row = await this.db.withTenant(p.tenantId, async (tx) => {
      const [cur] = await tx.query<FieldDef>(this.sql.lock, [p.tenantId, k]);
      if (!cur) return undefined;
      if (b.options !== undefined && cur.type !== 'select') {
        throw new BadRequestException('options: зөвхөн select төрөлд');
      }
      const [updated] = await tx.query<FieldDef>(this.sql.update, [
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

  /** Тодорхойлолтыг устгаж, тэр утгыг бүх машин/цэгээс арилгана (нэг transaction). */
  @Delete(':key')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('key') key: string): Promise<void> {
    FieldDefsController.need(p, this.spec.edit);
    const k = parse(fieldKey, key);
    const deleted = await this.db.withTenant(p.tenantId, async (tx) => {
      const rows = await tx.query(this.sql.remove, [p.tenantId, k]);
      if (rows.length === 0) return false;
      await tx.query(this.sql.clear, [p.tenantId, k]);
      return true;
    });
    if (!deleted) throw new NotFoundException();
  }
}
