import { Body, ConflictException, Controller, Get, Header, HttpCode, Inject, Post, Put, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { parse } from '../drivers/shared';
import { UserIdp } from '../idp/user-idp';
import { lockAsManager, manage } from './access';

// OpenAPI `getMfaPolicy` … `applyMfaPolicy` (M09, ADR-0038). Асаалттай эсэх нь зөвхөн Keycloak-д. Дуудлага нь transaction-ий гадна.

/** Нэг хүсэлтэд Keycloak-д тэмдэглэх хүн: хүсэлтийн хугацаанд багтах тоо. Үлдсэнийг дуудагч дахин дуудна. */
export const MFA_BATCH = 20;

const PolicyBody = z.strictObject({ everyone: z.boolean({ error: 'everyone: true эсвэл false' }) });

const POLICY_SQL = `SELECT t.mfa_everyone AS everyone, CASE WHEN t.mfa_everyone THEN
    (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id AND u.kind = 'staff' AND u.status = 'active' AND u.idp_subject IS NOT NULL
        AND NOT u.mfa_applied) ELSE 0 END AS remaining
  FROM tenants t WHERE t.id = $1`;
const SET_SQL = 'UPDATE tenants SET mfa_everyone = $2 WHERE id = $1 AND mfa_everyone <> $2 RETURNING 1';
const RESTART_SQL = `UPDATE users SET mfa_applied = false WHERE tenant_id = $1 AND kind = 'staff' AND mfa_applied`;
const NEXT_SQL = `SELECT u.id::text AS id, u.idp_subject AS subject FROM users u JOIN tenants t ON t.id = u.tenant_id AND t.mfa_everyone
  WHERE u.tenant_id = $1 AND u.kind = 'staff' AND u.status = 'active' AND u.idp_subject IS NOT NULL AND NOT u.mfa_applied
  ORDER BY u.id LIMIT ${String(MFA_BATCH)}`;
const APPLIED_SQL = 'UPDATE users SET mfa_applied = true WHERE tenant_id = $1 AND id = ANY($2::uuid[])';

export interface MfaPolicy {
  /** Бүх ажилтанд заавал. */
  everyone: boolean;
  /** Шаардлагыг хараахан тавиагүй хүн. */
  remaining: number;
}

const policy = async (tx: TenantTx, p: Principal): Promise<MfaPolicy> => {
  const [r] = await tx.query<MfaPolicy>(POLICY_SQL, [p.tenantId]);
  if (!r) throw new Error('байгууллага олдсонгүй');
  return r;
};

@Controller('v1/mfa-policy')
export class MfaPolicyController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(UserIdp) private readonly idp: UserIdp,
  ) {}

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal): Promise<MfaPolicy> {
    manage(p);
    return this.db.withTenant(p.tenantId, (tx) => policy(tx, p));
  }

  /** Унтраахад аль хэдийн холбосон апп салахгүй. */
  @Put()
  async set(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<MfaPolicy> {
    manage(p);
    const { everyone } = parse(PolicyBody, body);
    if (everyone) {
      // Өөрөө туршаагүй хүн бүгдээс шаардаж, өөрийгөө ч гаргахгүй.
      if ((await this.idp.mfa(p.sub)) !== true) throw new ConflictException('Эхлээд өөрийнхөө хоёр шатлалт нэвтрэлтийг асаана уу');
    }
    return this.db.withTenant(p.tenantId, async (tx) => {
      await lockAsManager(tx, p);
      if ((await tx.query(SET_SQL, [p.tenantId, everyone])).length > 0 && everyone) await tx.query(RESTART_SQL, [p.tenantId]);
      return policy(tx, p);
    });
  }

  /** Дараагийн хэсэгт шаардлага тавина: апп холбоогүй хүн гарч, дахин нэвтрэхдээ холбоно. `remaining` 0 болтол дуудна. */
  @Post('apply')
  @HttpCode(200)
  async apply(@CurrentPrincipal() p: Principal): Promise<MfaPolicy> {
    manage(p);
    const next = await this.db.withTenant(p.tenantId, (tx) => tx.query<{ id: string; subject: string }>(NEXT_SQL, [p.tenantId]));
    const done: string[] = [];
    const failed: unknown[] = [];
    for (let i = 0; i < next.length && failed.length === 0; i += 5) {
      const part = next.slice(i, i + 5);
      const results = await Promise.allSettled(part.map((u) => this.idp.requireMfa(u.subject)));
      results.forEach((r, k) => {
        const u = part[k];
        if (r.status === 'rejected') failed.push(r.reason);
        else if (u) done.push(u.id);
      });
    }
    const left = await this.db.withTenant(p.tenantId, async (tx) => {
      if (done.length > 0) await tx.query(APPLIED_SQL, [p.tenantId, done]);
      return policy(tx, p);
    });
    // Амжсан хэсэг нь тэмдэглэгдсэн: дахин дуудахад үлдсэнээс нь.
    if (failed.length > 0) throw new ServiceUnavailableException();
    return left;
  }
}
