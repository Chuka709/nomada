import { BadRequestException, Body, Controller, GoneException, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { parse } from '../drivers/shared';
import { DriverIdp } from './driver-idp';
import { parseInvite, weakPin } from './invite';

// OpenAPI `checkDriverInvite`, `activateDriver` (ADR-0022 §2): нэвтрэлтгүй, эрх нь холбоосын 256 битийн token. Token биед
// ирнэ: хаяг, лог-д үлдэхгүй. Хүчингүй холбоосын шалтгааныг ялгахгүй (410).

const FIND_SQL = `SELECT d.id::text AS id, d.name, d.app_login AS login, u.idp_subject AS subject, t.name AS organization
    FROM driver_app_invites i
    JOIN drivers d ON d.tenant_id = i.tenant_id AND d.id = i.driver_id AND d.status = 'active'
    JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id AND u.status = 'active' AND u.kind = 'driver'
    JOIN tenants t ON t.id = i.tenant_id
   WHERE i.tenant_id = $1 AND i.token_hash = $2 AND i.used_at IS NULL AND i.expires_at > now()`;
const CLAIM_SQL = `UPDATE driver_app_invites SET used_at = now()
   WHERE tenant_id = $1 AND token_hash = $2 AND used_at IS NULL AND expires_at > now() RETURNING 1`;
const RELEASE_SQL = 'UPDATE driver_app_invites SET used_at = NULL WHERE tenant_id = $1 AND token_hash = $2';
// Холбоос энэ хооронд солигдсон, эрх хаагдсан бол 0 мөр.
const DONE_SQL = `UPDATE drivers d SET app_activated_at = now()
    FROM driver_app_invites i, users u
   WHERE d.tenant_id = $1 AND i.tenant_id = $1 AND i.token_hash = $2 AND i.driver_id = d.id AND d.status = 'active'
     AND u.tenant_id = $1 AND u.id = d.user_id AND u.status = 'active' RETURNING 1`;

const Token = z.string().max(200);
const CheckBody = z.strictObject({ token: Token });
const ActivateBody = z.strictObject({ token: Token, pin: z.string().regex(/^\d{6}$/, { error: 'pin: 6 оронтой тоо' }) });

interface Found {
  id: string;
  name: string;
  login: string;
  subject: string;
  organization: string;
}
const gone = (): GoneException => new GoneException('Холбоос хүчингүй болсон. Диспетчерээсээ шинийг аваарай');

@Controller('v1/driver-activation')
@Public()
export class ActivationController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(DriverIdp) private readonly idp: DriverIdp,
  ) {}

  @Post('check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async check(@Body() body: unknown): Promise<{ name: string; organization: string; login: string }> {
    const { d } = await this.#find(parse(CheckBody, body).token);
    return { name: d.name, organization: d.organization, login: d.login };
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async activate(@Body() body: unknown): Promise<{ login: string }> {
    const b = parse(ActivateBody, body);
    const { d, tenantId, hash } = await this.#find(b.token);
    const weak = weakPin(b.pin, d.login);
    if (weak) throw new BadRequestException(weak);

    // Эхлээд эзэмшинэ: нэг холбоосоор хоёр хүн зэрэг PIN тавьж чадахгүй.
    const claimed = await this.db.withTenant(tenantId, (tx) => tx.query(CLAIM_SQL, [tenantId, hash]));
    if (claimed.length === 0) throw gone();
    try {
      const account = { login: d.login, name: d.name, tenantId, driverId: d.id, enabled: true };
      if (!(await this.idp.setPin(d.subject, b.pin)) || !(await this.idp.update(d.subject, account))) throw gone();
      // Хуучин PIN-ээ 5 удаа буруу оруулсан түгжээ шинэ PIN-д үлдэхгүй.
      await this.idp.unlock(d.subject);
    } catch (err) {
      await this.db.withTenant(tenantId, (tx) => tx.query(RELEASE_SQL, [tenantId, hash]));
      throw err;
    }
    const done = await this.db.withTenant(tenantId, (tx) => tx.query(DONE_SQL, [tenantId, hash]));
    if (done.length === 0) {
      await this.idp.closeQuietly(d.subject);
      throw gone();
    }
    return { login: d.login };
  }

  async #find(token: string): Promise<{ d: Found; tenantId: string; hash: Buffer }> {
    const parsed = parseInvite(token);
    if (!parsed) throw gone();
    const { tenantId, hash } = parsed;
    const [d] = await this.db.withTenant(tenantId, (tx) => tx.query<Found>(FIND_SQL, [tenantId, hash]));
    if (!d) throw gone();
    return { d, tenantId, hash };
  }
}
