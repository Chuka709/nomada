import { createHash } from 'node:crypto';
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
import { parse } from '../drivers/shared';
import { type DeviceOwner, DeviceSessions, type SessionList } from './device-sessions';
import { parseUserAgent } from './user-agent';

// OpenAPI `listMySessions` … `endOtherSessions` (M09): хүн бүр зөвхөн өөрийн нэвтэрсэн төхөөрөмжийг.

const DeviceBody = z.strictObject({
  user_agent: z.string().min(1).max(1_000, { error: 'user_agent: хэт урт' }),
  device_id: z.string().regex(/^[A-Za-z0-9_-]{43}$/, { error: 'device_id: буруу хэлбэр' }).optional(),
});
const MailBody = z.strictObject({ enabled: z.boolean({ error: 'enabled: true эсвэл false' }) });

const RECORD_SQL = `INSERT INTO user_sessions AS s (tenant_id, user_id, session_id, browser, os, mobile, device_hash)
  VALUES ($1, $2, $3, $4, $5, $6, $7)
  ON CONFLICT (tenant_id, user_id, session_id) DO UPDATE SET browser = excluded.browser, os = excluded.os, mobile = excluded.mobile,
    device_hash = coalesce(excluded.device_hash, s.device_hash)`;
// xmax = 0: шинээр нэмэгдсэн мөр, өөрөөр хэлбэл танихгүй хөтөч.
const DEVICE_SQL = `INSERT INTO user_devices (tenant_id, user_id, device_hash) VALUES ($1, $2, $3)
  ON CONFLICT (tenant_id, user_id, device_hash) DO UPDATE SET last_seen_at = now() RETURNING xmax = 0 AS fresh`;
const QUEUE_MAIL_SQL = `INSERT INTO user_login_mails (tenant_id, user_id, session_id)
  SELECT u.tenant_id, u.id, $3 FROM users u WHERE u.tenant_id = $1 AND u.id = $2 AND u.new_device_mail ON CONFLICT DO NOTHING`;
/** Нууц горимоор байнга нэвтэрдэг хүний жагсаалт хязгааргүй өсөхгүй. */
const MAX_DEVICES = 50;
const TRIM_DEVICES_SQL = `DELETE FROM user_devices WHERE tenant_id = $1 AND user_id = $2 AND device_hash IN (
  SELECT device_hash FROM user_devices WHERE tenant_id = $1 AND user_id = $2 ORDER BY last_seen_at DESC, device_hash OFFSET ${String(MAX_DEVICES)})`;
const MAIL_SQL = 'SELECT new_device_mail AS enabled FROM users WHERE tenant_id = $1 AND id = $2';
const SET_MAIL_SQL = 'UPDATE users SET new_device_mail = $3 WHERE tenant_id = $1 AND id = $2';
// Keycloak-ийн session, access token аль аль нь үүнээс хамаагүй эрт дуусна.
const TRIM_SQL = `DELETE FROM user_sessions WHERE tenant_id = $1 AND user_id = $2
   AND (created_at < now() - interval '90 days' OR revoked_at < now() - interval '1 day') AND session_id <> $3`;

@AllowInactiveTenant()
@Controller('v1/me/sessions')
export class MeSessionsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(DeviceSessions) private readonly sessions: DeviceSessions,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<SessionList & { new_device_mail: boolean }> {
    const list = await this.sessions.list({ tenantId: p.tenantId, userId: p.userId, sub: p.sub, keep: p.sessionId ?? null });
    const [m] = await this.db.withTenant(p.tenantId, (tx) => tx.query<{ enabled: boolean }>(MAIL_SQL, [p.tenantId, p.userId]));
    return { ...list, new_device_mail: m?.enabled ?? false };
  }

  /** Энэ session-ий хөтөч. Вэб нэвтрэх үед илгээнэ; `device_id` нь танихгүй бол эзэнд нь и-мэйл (асаасан бол). */
  @Put('current')
  @HttpCode(204)
  async record(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    const b = parse(DeviceBody, body);
    const d = parseUserAgent(b.user_agent);
    const device = b.device_id === undefined ? null : createHash('sha256').update(b.device_id).digest();
    const sid = current(p);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(RECORD_SQL, [p.tenantId, p.userId, sid, d.browser, d.os, d.mobile, device]);
      await tx.query(TRIM_SQL, [p.tenantId, p.userId, sid]);
      if (!device) return;
      const [known] = await tx.query<{ fresh: boolean }>(DEVICE_SQL, [p.tenantId, p.userId, device]);
      if (!known?.fresh) return;
      await tx.query(QUEUE_MAIL_SQL, [p.tenantId, p.userId, sid]);
      await tx.query(TRIM_DEVICES_SQL, [p.tenantId, p.userId]);
    });
  }

  /** Шинэ төхөөрөмжийн и-мэйл: анхнаасаа унтраалттай. */
  @Put('mail')
  @HttpCode(204)
  async setMail(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    const { enabled } = parse(MailBody, body);
    await this.db.withTenant(p.tenantId, (tx) => tx.query(SET_MAIL_SQL, [p.tenantId, p.userId, enabled]));
  }

  @Delete(':session_id')
  @HttpCode(204)
  async end(@CurrentPrincipal() p: Principal, @Param('session_id') id: string): Promise<void> {
    const o = mine(p);
    if (id === o.keep) throw new ConflictException('Энэ төхөөрөмжөөс гарах бол дээд талын цэсний «Гарах»-ыг ашиглана уу');
    if (!(await this.sessions.end(o, id))) throw new NotFoundException('Энэ төхөөрөмж аль хэдийн гарсан байна');
  }

  /** Одоогийнхоос бусад бүх session, бусад хөтчийн push. */
  @Delete()
  @HttpCode(204)
  async endOthers(@CurrentPrincipal() p: Principal): Promise<void> {
    await this.sessions.endOthers(mine(p));
  }
}

function current(p: Principal): string {
  if (!p.sessionId) throw new ConflictException('Дахин нэвтэрч байж энэ үйлдлийг хийнэ');
  return p.sessionId;
}
const mine = (p: Principal): DeviceOwner => ({ tenantId: p.tenantId, userId: p.userId, sub: p.sub, keep: current(p) });
