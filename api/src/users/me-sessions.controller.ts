import {
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Put,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowInactiveTenant, CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { parse } from '../drivers/shared';
import { type IdpSession, UserIdp } from '../idp/user-idp';
import { RealtimeKick } from '../realtime/realtime-kick';
import { parseUserAgent } from './user-agent';

// OpenAPI `listMySessions` … `endOtherSessions` (M09): хүн бүр зөвхөн өөрийн нэвтэрсэн төхөөрөмжийг. Аль session нээлттэйг
// Keycloak мэднэ; санд зөвхөн хөтчийн нэр, цуцалсан тэмдэг.

const DeviceBody = z.strictObject({ user_agent: z.string().min(1).max(1_000, { error: 'user_agent: хэт урт' }) });

const DEVICES_SQL = `SELECT session_id, browser, os, mobile FROM user_sessions
   WHERE tenant_id = $1 AND user_id = $2 AND session_id = ANY($3::text[])`;
const RECORD_SQL = `INSERT INTO user_sessions AS s (tenant_id, user_id, session_id, browser, os, mobile) VALUES ($1, $2, $3, $4, $5, $6)
  ON CONFLICT (tenant_id, user_id, session_id) DO UPDATE SET browser = excluded.browser, os = excluded.os, mobile = excluded.mobile`;
// Keycloak-ийн session, access token аль аль нь үүнээс хамаагүй эрт дуусна.
const TRIM_SQL = `DELETE FROM user_sessions WHERE tenant_id = $1 AND user_id = $2
   AND (created_at < now() - interval '90 days' OR revoked_at < now() - interval '1 day') AND session_id <> $3`;
const REVOKE_SQL = `INSERT INTO user_sessions AS s (tenant_id, user_id, session_id, revoked_at)
  SELECT $1, $2, x, now() FROM unnest($3::text[]) x
  ON CONFLICT (tenant_id, user_id, session_id) DO UPDATE SET revoked_at = coalesce(s.revoked_at, excluded.revoked_at)`;
const OTHER_PUSH_SQL = `SELECT count(*)::int AS n FROM user_push_devices
   WHERE tenant_id = $1 AND user_id = $2 AND session_id IS DISTINCT FROM $3`;
const DROP_PUSH_SQL = 'DELETE FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2 AND session_id = $3';
const DROP_OTHER_PUSH_SQL = 'DELETE FROM user_push_devices WHERE tenant_id = $1 AND user_id = $2 AND session_id IS DISTINCT FROM $3';
/** Keycloak руу зэрэг явуулах дуудлага. */
const PARALLEL = 10;

export interface SessionView {
  id: string;
  current: boolean;
  /** `null` — танигдаагүй, эсвэл энэ боломжоос өмнө нэвтэрсэн. */
  browser: string | null;
  os: string | null;
  mobile: boolean;
  ip: string | null;
  started_at: string;
  last_seen_at: string;
}
interface DeviceRow {
  session_id: string;
  browser: string | null;
  os: string | null;
  mobile: boolean;
}

@AllowInactiveTenant()
@Controller('v1/me/sessions')
export class MeSessionsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(UserIdp) private readonly idp: UserIdp,
    @Inject(RealtimeKick) private readonly realtime: RealtimeKick,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: SessionView[]; other_push_devices: number }> {
    const open = await this.idp.sessions(p.sub);
    const { rows, push } = await this.db.withTenant(p.tenantId, async (tx) => {
      const [c] = await tx.query<{ n: number }>(OTHER_PUSH_SQL, [p.tenantId, p.userId, p.sessionId ?? null]);
      return { rows: await tx.query<DeviceRow>(DEVICES_SQL, [p.tenantId, p.userId, open.map((s) => s.id)]), push: c?.n ?? 0 };
    });
    const devices = new Map(rows.map((r) => [r.session_id, r]));
    const data = open.map((s) => view(s, devices.get(s.id), p.sessionId));
    // Одоогийнх эхэнд, дараа нь сүүлд ашигласнаар.
    data.sort((a, b) => Number(b.current) - Number(a.current) || b.last_seen_at.localeCompare(a.last_seen_at) || a.id.localeCompare(b.id));
    return { data, other_push_devices: push };
  }

  /** Энэ session-ий хөтөч. Вэб нэвтрэх үед илгээнэ. */
  @Put('current')
  @HttpCode(204)
  async record(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    const d = parseUserAgent(parse(DeviceBody, body).user_agent);
    const sid = current(p);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(RECORD_SQL, [p.tenantId, p.userId, sid, d.browser, d.os, d.mobile]);
      await tx.query(TRIM_SQL, [p.tenantId, p.userId, sid]);
    });
  }

  @Delete(':session_id')
  @HttpCode(204)
  async end(@CurrentPrincipal() p: Principal, @Param('session_id') id: string): Promise<void> {
    if (id === current(p)) throw new ConflictException('Энэ төхөөрөмжөөс гарах бол дээд талын цэсний «Гарах»-ыг ашиглана уу');
    // Эзнийг нь шалгана: бусдын session «олдсонгүй».
    if (!(await this.idp.sessions(p.sub)).some((s) => s.id === id)) throw new NotFoundException('Энэ төхөөрөмж аль хэдийн гарсан байна');
    await this.#end(p, [id], (tx) => tx.query(DROP_PUSH_SQL, [p.tenantId, p.userId, id]));
  }

  /** Одоогийнхоос бусад бүх session, бусад хөтчийн push. */
  @Delete()
  @HttpCode(204)
  async endOthers(@CurrentPrincipal() p: Principal): Promise<void> {
    const sid = current(p);
    const others = (await this.idp.sessions(p.sub)).filter((s) => s.id !== sid).map((s) => s.id);
    await this.#end(p, others, (tx) => tx.query(DROP_OTHER_PUSH_SQL, [p.tenantId, p.userId, sid]));
  }

  // Эхлээд сан: Keycloak дундаас нь унасан ч төхөөрөмж API-д хүрэхгүй. Дахин дарахад үлдсэнийг нь хаана.
  async #end(p: Principal, ids: string[], dropPush: (tx: TenantTx) => Promise<unknown>): Promise<void> {
    await this.db.withTenant(p.tenantId, async (tx) => {
      if (ids.length > 0) await tx.query(REVOKE_SQL, [p.tenantId, p.userId, ids]);
      await dropPush(tx);
    });
    if (ids.length === 0) return;
    await this.realtime.renewQuietly(p.userId);
    for (let i = 0; i < ids.length; i += PARALLEL) {
      await Promise.all(ids.slice(i, i + PARALLEL).map((id) => this.idp.endSession(id)));
    }
  }
}

function current(p: Principal): string {
  if (!p.sessionId) throw new ConflictException('Дахин нэвтэрч байж энэ үйлдлийг хийнэ');
  return p.sessionId;
}
const view = (s: IdpSession, d: DeviceRow | undefined, sid: string | undefined): SessionView => ({
  id: s.id,
  current: s.id === sid,
  browser: d?.browser ?? null,
  os: d?.os ?? null,
  mobile: d?.mobile ?? false,
  ip: s.ipAddress ?? null,
  started_at: new Date(s.start).toISOString(),
  last_seen_at: new Date(s.lastAccess).toISOString(),
});
