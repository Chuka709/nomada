import { Body, Controller, Get, Header, HttpCode, Inject, Post, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, driverOf, ForDriver, type Principal } from '../auth/principal';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { DatabaseService } from '../db/database.service';
import { parse } from '../drivers/shared';
import { isPushEndpoint } from '../notify/push-endpoint';

// OpenAPI `getMyPush`, `putMyPushDevice` (ADR-0022 §7). Унтраахад хөтчийн бүртгэлийг цуцлахад хангалттай: дараагийн
// илгээлтэд push үйлчилгээ 410 өгч, notify процесс мөрийг устгана.

/** Нэг жолоочийн төхөөрөмж: хуучныг нь хасна. */
const MAX_DEVICES = 5;

const UPSERT_SQL = `INSERT INTO driver_push_devices AS d (tenant_id, driver_id, endpoint, p256dh, auth)
  VALUES ($1, $2::uuid, $3, $4, $5)
  ON CONFLICT (tenant_id, endpoint) DO UPDATE
    SET driver_id = excluded.driver_id, p256dh = excluded.p256dh, auth = excluded.auth, seen_at = now()`;
const TRIM_SQL = `DELETE FROM driver_push_devices WHERE tenant_id = $1 AND id IN (
  SELECT id FROM driver_push_devices WHERE tenant_id = $1 AND driver_id = $2::uuid
   ORDER BY seen_at DESC, id OFFSET ${String(MAX_DEVICES)})`;

const bytes = (name: string, size: number) =>
  z
    .string({ error: `${name}: алга` })
    .regex(/^[\w-]{1,100}={0,2}$/, { error: `${name}: base64url биш` })
    .transform((v) => Buffer.from(v, 'base64url'))
    .refine((b) => b.length === size, { error: `${name}: урт буруу` });
const DeviceBody = z.strictObject({
  endpoint: z.string({ error: 'endpoint: хаяг алга' }),
  p256dh: bytes('p256dh', 65).refine((b) => b[0] === 4, { error: 'p256dh: түлхүүр биш' }),
  auth: bytes('auth', 16),
});

@NeedsModule('delivery')
@Controller('v1/my/push')
@ForDriver()
export class MyPushController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(): { public_key: string | null } {
    return { public_key: this.env.VAPID_PUBLIC_KEY ?? null };
  }

  @Post('devices')
  @HttpCode(204)
  async add(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    const driver = driverOf(p);
    const b = parse(
      DeviceBody.refine((x) => isPushEndpoint(x.endpoint, { allowLocal: this.env.PUSH_ALLOW_LOCAL }), {
        error: 'endpoint: танигдаагүй push үйлчилгээ',
      }),
      body,
    );
    if (!this.env.VAPID_PUBLIC_KEY) throw new ServiceUnavailableException('Мэдэгдэл тохируулаагүй байна');
    await this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(UPSERT_SQL, [p.tenantId, driver, b.endpoint, b.p256dh, b.auth]);
      await tx.query(TRIM_SQL, [p.tenantId, driver]);
    });
  }
}
