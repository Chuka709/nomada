import { BadRequestException, Body, Controller, Get, Header, Inject, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { need, parse, pathId, requireDriver } from '../drivers/shared';

// OpenAPI `getDriverAppUnits`, `setDriverAppUnits` (M04): жолооч аппаасаа сонгож болох машин. Анхнаасаа хоосон.
// Хэрэглэгч зөвхөн өөрт харагдах машиныг харж, өөрчилнө; бусад нь `hidden` тоогоор, хөндөгдөхгүй үлдэнэ.

export const MAX_APP_UNITS = 200;

const VISIBLE = '(SELECT unit_id FROM app.visible_unit_ids($3))';
const LIST_SQL = `SELECT u.id::text AS id, u.name, u.plate_number, u.id IN ${VISIBLE} AS visible
    FROM driver_units x JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id AND u.status <> 'deleted'
   WHERE x.tenant_id = $1 AND x.driver_id = $2::uuid ORDER BY u.name, u.id`;
const LOCK_SQL = 'SELECT 1 FROM drivers WHERE tenant_id = $1 AND id = $2::uuid FOR UPDATE';
const UNKNOWN_SQL = `SELECT x.id FROM unnest($1::uuid[]) x (id) WHERE x.id NOT IN (SELECT unit_id FROM app.visible_unit_ids($2)) LIMIT 1`;
const DROP_SQL = `DELETE FROM driver_units WHERE tenant_id = $1 AND driver_id = $2::uuid
     AND unit_id IN ${VISIBLE} AND unit_id <> ALL($4::uuid[])`;
const ADD_SQL = `INSERT INTO driver_units (tenant_id, driver_id, unit_id)
  SELECT $1, $2::uuid, x.id FROM unnest($3::uuid[]) x (id) ON CONFLICT DO NOTHING`;

const Units = z.strictObject({
  unit_ids: z
    .array(z.guid({ error: 'unit_ids: UUID биш' }).transform((v) => v.toLowerCase()), { error: 'unit_ids: жагсаалт' })
    .max(MAX_APP_UNITS, { error: `unit_ids: ${String(MAX_APP_UNITS)} хүртэл` }),
});

export interface AppUnits {
  data: { id: string; name: string; plate_number: string | null }[];
  hidden: number;
}
async function read(tx: TenantTx, p: Principal, driver: string): Promise<AppUnits> {
  const rows = await tx.query<AppUnits['data'][number] & { visible: boolean }>(LIST_SQL, [p.tenantId, driver, p.userId]);
  const data = rows.filter((r) => r.visible).map(({ id, name, plate_number }) => ({ id, name, plate_number }));
  return { data, hidden: rows.length - data.length };
}

@NeedsModule('delivery')
@Controller('v1/drivers/:driver_id/app-units')
export class AppUnitsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string): Promise<AppUnits> {
    need(p, 'drivers.view');
    const id = pathId(raw);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await requireDriver(tx, p, id);
      return read(tx, p, id);
    });
  }

  @Put()
  async set(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string, @Body() body: unknown): Promise<AppUnits> {
    need(p, 'drivers.manage');
    const id = pathId(raw);
    const { unit_ids } = parse(Units, body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await requireDriver(tx, p, id);
      await tx.query(LOCK_SQL, [p.tenantId, id]);
      if ((await tx.query(UNKNOWN_SQL, [unit_ids, p.userId])).length > 0) throw new BadRequestException('unit_ids: машин олдсонгүй');
      await tx.query(DROP_SQL, [p.tenantId, id, p.userId, unit_ids]);
      await tx.query(ADD_SQL, [p.tenantId, id, unit_ids]);
      return read(tx, p, id);
    });
  }
}
