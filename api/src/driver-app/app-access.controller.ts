import {
  BadRequestException,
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
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { need, parse, pathId, requireDriver } from '../drivers/shared';
import { DriverIdp, LoginTakenError } from './driver-idp';
import { INVITE_TTL_H, loginFromPhone, newInvite } from './invite';

// OpenAPI `getDriverAppAccess` … (ADR-0022 §2). Диспетчер эрх нээж, нэг удаагийн холбоос авна; PIN-ийг хэзээ ч харахгүй.
// Дараалал: Keycloak-д эхэлж хаагаад дараа нь санд бичнэ — аль нэг нь бүтэлгүйтвэл эрх хаалттай талдаа үлдэнэ.

const ROW_SQL = `SELECT d.name, d.phone, d.status, d.app_login, d.app_activated_at, d.consent_at,
         u.status AS user_status, u.idp_subject AS subject, i.expires_at, i.used_at
    FROM drivers d
    LEFT JOIN users u ON u.tenant_id = d.tenant_id AND u.id = d.user_id
    LEFT JOIN driver_app_invites i ON i.tenant_id = d.tenant_id AND i.driver_id = d.id
   WHERE d.tenant_id = $1 AND d.id = $2::uuid`;
const LOCK_SQL = 'SELECT status, user_id::text AS user_id FROM drivers WHERE tenant_id = $1 AND id = $2::uuid FOR UPDATE';
const ADD_USER_SQL = `INSERT INTO users (tenant_id, idp_subject, display_name, role_id, unit_access, kind)
  SELECT d.tenant_id, $3, d.name, r.id, 'groups', 'driver'
    FROM drivers d JOIN roles r ON r.tenant_id = d.tenant_id AND r.builtin = 'driver'
   WHERE d.tenant_id = $1 AND d.id = $2::uuid RETURNING id::text AS id`;
const OPEN_USER_SQL = `UPDATE users SET idp_subject = $3, status = 'active' WHERE tenant_id = $1 AND id = $2::uuid AND kind = 'driver'`;
const LINK_SQL = `UPDATE drivers SET user_id = $3::uuid, app_login = $4, app_activated_at = NULL
   WHERE tenant_id = $1 AND id = $2::uuid`;
const INVITE_SQL = `INSERT INTO driver_app_invites (tenant_id, driver_id, token_hash, expires_at, created_by)
  VALUES ($1, $2::uuid, $3, now() + make_interval(hours => $4), $5)
  ON CONFLICT (tenant_id, driver_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at,
    used_at = NULL, created_by = excluded.created_by, created_at = now()
  RETURNING expires_at`;
const CLOSE_SQL = `UPDATE users SET status = 'disabled' WHERE tenant_id = $1 AND kind = 'driver'
     AND id = (SELECT user_id FROM drivers WHERE tenant_id = $1 AND id = $2::uuid)`;
const CLEAR_SQL = 'UPDATE drivers SET app_activated_at = NULL WHERE tenant_id = $1 AND id = $2::uuid';
const DROP_DEVICES_SQL = 'DELETE FROM driver_push_devices WHERE tenant_id = $1 AND driver_id = $2::uuid';
const DROP_INVITE_SQL = 'DELETE FROM driver_app_invites WHERE tenant_id = $1 AND driver_id = $2::uuid';

const OpenBody = z
  .strictObject({
    login: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[0-9a-z._-]{3,64}$/, { error: 'login: 3–64 тэмдэгт, латин үсэг, тоо, . _ -' })
      .optional(),
  })
  .default({});

interface Row {
  name: string;
  phone: string | null;
  status: 'active' | 'archived';
  app_login: string | null;
  app_activated_at: Date | null;
  consent_at: Date | null;
  user_status: 'active' | 'disabled' | null;
  subject: string | null;
  expires_at: Date | null;
  used_at: Date | null;
}
export interface AppAccessView {
  /** none — нээгээгүй эсвэл хаасан; invited — холбоос хүлээгдэж байна; expired — ашиглаагүй дууссан; active. */
  status: 'none' | 'invited' | 'expired' | 'active';
  login: string | null;
  activated_at: string | null;
  invite_expires_at: string | null;
  consent_at: string | null;
  /** 5 буруу PIN. `null` — одоо мэдэх боломжгүй. */
  locked: boolean | null;
}

@NeedsModule('delivery')
@Controller('v1/drivers/:driver_id/app-access')
export class AppAccessController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(DriverIdp) private readonly idp: DriverIdp,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string): Promise<AppAccessView> {
    need(p, 'drivers.view');
    const r = await this.#row(p, pathId(raw));
    const open = r.user_status === 'active' && r.status === 'active';
    const status = !open
      ? 'none'
      : r.app_activated_at
        ? 'active'
        : r.expires_at && !r.used_at && r.expires_at.getTime() > Date.now()
          ? 'invited'
          : 'expired';
    const locked = status === 'active' && r.subject ? await this.idp.locked(r.subject).catch(() => null) : false;
    return {
      status,
      login: r.app_login,
      activated_at: r.app_activated_at?.toISOString() ?? null,
      invite_expires_at: status === 'invited' ? (r.expires_at?.toISOString() ?? null) : null,
      consent_at: r.consent_at?.toISOString() ?? null,
      locked,
    };
  }

  /** Эрх нээх, эсвэл шинэ холбоос: өмнөх холбоос, PIN, session бүгд хүчингүй болно. */
  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async open(
    @CurrentPrincipal() p: Principal,
    @Param('driver_id') raw: string,
    @Body() body: unknown,
  ): Promise<{ login: string; token: string; expires_at: string }> {
    need(p, 'drivers.manage');
    const id = pathId(raw);
    const b = parse(OpenBody, body ?? {});
    const r = await this.#row(p, id);
    if (r.status !== 'active') throw new ConflictException('Ажлаас гарсан жолооч');
    const login = b.login ?? r.app_login ?? loginFromPhone(r.phone);
    if (!login) throw new BadRequestException('login: жолоочид утасны дугаар алга, нэвтрэх нэр оруулна уу');

    const account = { login, name: r.name, tenantId: p.tenantId, driverId: id, enabled: false };
    let subject = r.subject;
    try {
      if (!subject || !(await this.idp.update(subject, account))) subject = await this.idp.create(account);
    } catch (err) {
      if (!(err instanceof LoginTakenError)) throw err;
      // Хэнийх болохыг хэлэхгүй: өөр байгууллагынх байж болно.
      throw new ConflictException({ statusCode: 409, error: 'Conflict', code: 'login_taken', message: `«${login}» нэвтрэх нэр ашиглагдаж байна. Өөр нэр сонгоно уу` });
    }
    await this.idp.logout(subject);

    const { token, hash } = newInvite(p.tenantId);
    const expires = await this.db.withTenant(p.tenantId, async (tx) => {
      const [d] = await tx.query<{ status: string; user_id: string | null }>(LOCK_SQL, [p.tenantId, id]);
      if (!d) throw new NotFoundException();
      if (d.status !== 'active') throw new ConflictException('Ажлаас гарсан жолооч');
      let user = d.user_id;
      if (user) await tx.query(OPEN_USER_SQL, [p.tenantId, user, subject]);
      else user = (await tx.query<{ id: string }>(ADD_USER_SQL, [p.tenantId, id, subject]))[0]?.id ?? null;
      if (!user) throw new Error('«Жолооч» үүрэг байгууллагад алга');
      await tx.query(LINK_SQL, [p.tenantId, id, user, login]);
      const [i] = await tx.query<{ expires_at: Date }>(INVITE_SQL, [p.tenantId, id, hash, INVITE_TTL_H, p.userId]);
      if (!i) throw new Error('холбоос үүссэнгүй');
      return i.expires_at;
    });
    return { login, token, expires_at: expires.toISOString() };
  }

  @Delete()
  @HttpCode(204)
  async close(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string): Promise<void> {
    need(p, 'drivers.manage');
    const id = pathId(raw);
    const r = await this.#row(p, id);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(LOCK_SQL, [p.tenantId, id]);
      await tx.query(CLOSE_SQL, [p.tenantId, id]);
      await tx.query(CLEAR_SQL, [p.tenantId, id]);
      await tx.query(DROP_INVITE_SQL, [p.tenantId, id]);
    });
    if (r.subject) await this.idp.closeQuietly(r.subject);
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string): Promise<void> {
    await this.idp.logout(await this.#subject(p, raw));
    // Алдсан утсанд мэдэгдэл ирэхгүй. Эзэн нь дахин нэвтрэхэд апп өөрөө бүртгүүлнэ.
    await this.db.withTenant(p.tenantId, (tx) => tx.query(DROP_DEVICES_SQL, [p.tenantId, pathId(raw)]));
  }

  @Post('unlock')
  @HttpCode(204)
  async unlock(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string): Promise<void> {
    await this.idp.unlock(await this.#subject(p, raw));
  }

  async #subject(p: Principal, raw: string): Promise<string> {
    need(p, 'drivers.manage');
    const r = await this.#row(p, pathId(raw));
    if (!r.subject || r.user_status !== 'active') throw new ConflictException('Аппын эрх нээгээгүй');
    return r.subject;
  }
  async #row(p: Principal, id: string): Promise<Row> {
    return this.db.withTenant(p.tenantId, async (tx) => {
      await requireDriver(tx, p, id);
      const [r] = await tx.query<Row>(ROW_SQL, [p.tenantId, id]);
      if (!r) throw new NotFoundException();
      return r;
    });
  }
}
