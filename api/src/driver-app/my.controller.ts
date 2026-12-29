import { Body, Controller, Get, Header, HttpCode, Inject, NotFoundException, Post } from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, driverOf, ForDriver, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { parse } from '../drivers/shared';

// OpenAPI `getMyProfile`, `giveMyConsent` (ADR-0022): нэвтэрсэн жолооч зөвхөн өөрийгөө.

/** Танилцуулгын эх бичвэр (`mobile/src/consent.ts`) өөрчлөгдвөл нэмнэ: бүх жолооч дахин зөвшөөрнө. */
export const CONSENT_VERSION = '2026-12-29';

const PROFILE_SQL = `SELECT d.id::text AS id, d.name, d.app_login AS login, t.name AS organization, t.timezone,
         d.consent_version = $3 AS consented, d.consent_at,
         (SELECT json_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number)
            FROM driver_assignments a JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id AND u.status <> 'deleted'
           WHERE a.tenant_id = d.tenant_id AND a.driver_id = d.id AND a.ended_at IS NULL) AS unit,
         EXISTS (SELECT 1 FROM driver_units x JOIN units u ON u.tenant_id = x.tenant_id AND u.id = x.unit_id AND u.status <> 'deleted'
                  WHERE x.tenant_id = d.tenant_id AND x.driver_id = d.id) AS can_choose_unit
    FROM drivers d JOIN tenants t ON t.id = d.tenant_id
   WHERE d.tenant_id = $1 AND d.id = $2::uuid`;
// Давтан дарахад анхны цаг үлдэнэ.
const CONSENT_SQL = `UPDATE drivers SET consent_version = $3, consent_at = now()
   WHERE tenant_id = $1 AND id = $2::uuid AND consent_version IS DISTINCT FROM $3`;
const ConsentBody = z.strictObject({
  version: z.literal(CONSENT_VERSION, { error: 'version: танилцуулга шинэчлэгдсэн. Аппаа дахин нээнэ үү' }),
});

interface Row {
  id: string;
  name: string;
  login: string;
  organization: string;
  timezone: string;
  consented: boolean | null;
  consent_at: Date | null;
  unit: { id: string; name: string; plate_number: string | null } | null;
  /** Диспетчер сонгох машин зөвшөөрсөн (`listMyUnits`). */
  can_choose_unit: boolean;
}
export interface MyProfile extends Omit<Row, 'consented' | 'consent_at'> {
  consent: { version: string; accepted_at: string | null };
}

@NeedsModule('delivery')
@Controller('v1/my')
@ForDriver()
export class MyController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get('profile')
  @Header('Cache-Control', 'no-store')
  async profile(@CurrentPrincipal() p: Principal): Promise<MyProfile> {
    const [r] = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row>(PROFILE_SQL, [p.tenantId, driverOf(p), CONSENT_VERSION]),
    );
    if (!r) throw new NotFoundException();
    const { consented, consent_at, ...rest } = r;
    const accepted = consented ? (consent_at?.toISOString() ?? null) : null;
    return { ...rest, consent: { version: CONSENT_VERSION, accepted_at: accepted } };
  }

  @Post('consent')
  @HttpCode(204)
  async consent(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    const b = parse(ConsentBody, body);
    await this.db.withTenant(p.tenantId, (tx) => tx.query(CONSENT_SQL, [p.tenantId, driverOf(p), b.version]));
  }
}
