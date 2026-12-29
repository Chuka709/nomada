import { Body, ConflictException, Controller, Get, Header, HttpCode, Inject, NotFoundException, Post } from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, driverOf, ForDriver, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { lockAssignments, parse } from '../drivers/shared';

// OpenAPI `listMyUnits`, `takeMyUnit`, `autoTakeMyUnit`, `leaveMyUnit` (M04 [P1]): жолооч аппаасаа машинаа сонгоно.
// Зөвхөн диспетчерийн зөвшөөрсөн машин (driver_units): машинд сууснаар түүний маршрут, харилцагчийн утас, хаяг нээгдэнэ.

const COLUMNS = `u.id::text AS id, u.name, u.plate_number,
         coalesce(cur.driver_id = $2::uuid, false) AS current, coalesce(cur.driver_id <> $2::uuid, false) AS occupied`;
const FROM = `FROM driver_units x JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id AND u.status <> 'deleted'
    LEFT JOIN driver_assignments cur ON cur.tenant_id = x.tenant_id AND cur.unit_id = x.unit_id AND cur.ended_at IS NULL
   WHERE x.tenant_id = $1 AND x.driver_id = $2::uuid`;
// Сүүлд явсан машин эхэнд.
const LIST_SQL = `SELECT ${COLUMNS} ${FROM}
   ORDER BY (SELECT max(a.started_at) FROM driver_assignments a
              WHERE a.tenant_id = x.tenant_id AND a.driver_id = x.driver_id AND a.unit_id = x.unit_id) DESC NULLS LAST,
            u.name, u.id`;
const CURRENT_SQL = `SELECT a.id::text AS id, a.unit_id::text AS unit_id FROM driver_assignments a
    JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id AND u.status <> 'deleted'
   WHERE a.tenant_id = $1 AND a.driver_id = $2::uuid AND a.ended_at IS NULL`;
// Замд гарсан, дуусаагүй маршрут: жолооч нь солигдвол хүргэлт эзэнгүй үлдэнэ. Хэзээ ч хаагаагүй хуучин маршрут саад болохгүй.
const ON_ROUTE_SQL = `SELECT 1 FROM routes r JOIN tenants t ON t.id = r.tenant_id
   WHERE r.tenant_id = $1 AND r.unit_id = $2::uuid AND r.started_at IS NOT NULL AND r.finished_at IS NULL
     AND r.service_date >= (now() AT TIME ZONE t.timezone)::date - 1 LIMIT 1`;
const ASSIGN_SQL = `SELECT app.assign_driver($1::uuid, $2::uuid, NULL, NULL, 'app')`;
const END_SQL = 'SELECT app.end_driver_assignment($1::uuid, NULL)';

const TakeBody = z.strictObject({
  unit_id: z.guid({ error: 'unit_id: UUID биш' }).transform((v) => v.toLowerCase()),
  take_over: z.boolean({ error: 'take_over: true, false' }).default(false),
});

export interface MyUnit {
  id: string;
  name: string;
  plate_number: string | null;
  current: boolean;
  /** Өөр жолооч явж байна. Хэн болохыг хэлэхгүй. */
  occupied: boolean;
}
const conflict = (code: string, message: string): ConflictException =>
  new ConflictException({ statusCode: 409, error: 'Conflict', code, message });

async function refuseOnRoute(tx: TenantTx, tenant: string, unit: string, message: string): Promise<void> {
  if ((await tx.query(ON_ROUTE_SQL, [tenant, unit])).length > 0) throw conflict('on_route', message);
}
const OWN_ROUTE = 'Замд гарсан маршрут дуусаагүй байна. Машинаа солих бол диспетчертээ хандана уу';

@NeedsModule('delivery')
@Controller('v1/my')
@ForDriver()
export class MyUnitController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get('units')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: MyUnit[] }> {
    return { data: await this.db.withTenant(p.tenantId, (tx) => tx.query<MyUnit>(LIST_SQL, [p.tenantId, driverOf(p)])) };
  }

  @Post('unit')
  @HttpCode(204)
  async take(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    const b = parse(TakeBody, body);
    const driver = driverOf(p);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await lockAssignments(tx, p.tenantId);
      const unit = (await tx.query<MyUnit>(LIST_SQL, [p.tenantId, driver])).find((u) => u.id === b.unit_id);
      if (!unit) throw new NotFoundException('Энэ машиныг сонгох эрхгүй байна. Диспетчертээ хандана уу');
      if (unit.current) return;
      const [now] = await tx.query<{ unit_id: string }>(CURRENT_SQL, [p.tenantId, driver]);
      if (now) await refuseOnRoute(tx, p.tenantId, now.unit_id, OWN_ROUTE);
      if (unit.occupied) {
        await refuseOnRoute(tx, p.tenantId, unit.id, 'Энэ машин өөр жолоочтой маршрутад явж байна. Диспетчертээ хандана уу');
        if (!b.take_over) throw conflict('occupied', 'Энэ машинд өөр жолооч бүртгэлтэй байна');
      }
      await tx.query(ASSIGN_SQL, [driver, unit.id]);
    });
  }

  /** Нэвтрэх үед: машингүй, сонгох нь ганц, тэр нь сул бол шууд онооно. Бусад үед юу ч хийхгүй. */
  @Post('unit/auto')
  @HttpCode(200)
  async auto(@CurrentPrincipal() p: Principal): Promise<{ assigned: boolean }> {
    const driver = driverOf(p);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await lockAssignments(tx, p.tenantId);
      if ((await tx.query(CURRENT_SQL, [p.tenantId, driver])).length > 0) return { assigned: false };
      const [only, ...more] = await tx.query<MyUnit>(LIST_SQL, [p.tenantId, driver]);
      if (!only || more.length > 0 || only.occupied) return { assigned: false };
      await tx.query(ASSIGN_SQL, [driver, only.id]);
      return { assigned: true };
    });
  }

  /** Аль хэдийн буусан бол алдаа биш. Өөрөө сонгох эрхгүй жолоочийг зөвхөн диспетчер чөлөөлнө. */
  @Post('unit/leave')
  @HttpCode(204)
  async leave(@CurrentPrincipal() p: Principal): Promise<void> {
    const driver = driverOf(p);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await lockAssignments(tx, p.tenantId);
      if ((await tx.query(LIST_SQL, [p.tenantId, driver])).length === 0) {
        throw new NotFoundException('Машинаа өөрөө солих эрхгүй байна. Диспетчертээ хандана уу');
      }
      const [now] = await tx.query<{ id: string; unit_id: string }>(CURRENT_SQL, [p.tenantId, driver]);
      if (!now) return;
      await refuseOnRoute(tx, p.tenantId, now.unit_id, OWN_ROUTE);
      await tx.query(END_SQL, [now.id]);
    });
  }
}
