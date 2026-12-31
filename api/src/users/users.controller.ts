import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { parse, pathId } from '../drivers/shared';
import { EmailTakenError, UserIdp } from '../idp/user-idp';
import { RealtimeKick } from '../realtime/realtime-kick';
import { assignableRole, covers, lockAsManager, manage } from './access';
import { DeviceSessions } from './device-sessions';

// OpenAPI `listUsers` … `resetUserMfa` (M09). Нууц үг энэ API-аар хэзээ ч дамжихгүй: Keycloak имэйлээр холбоос илгээнэ.
// Keycloak-ийн дуудлага transaction-ий гадна; дундаас нь тасарвал «Дахин илгээх» нь дутууг нь гүйцээнэ.

export const MAX_USERS = 500;

const FIELDS = {
  display_name: z.string().trim().min(1, { error: 'display_name: хоосон байж болохгүй' }).max(200, { error: 'display_name: 200 тэмдэгтээс урт' }),
  role_id: z.guid({ error: 'role_id: UUID биш' }).toLowerCase(),
  // null — бүх машин.
  group_ids: z
    .array(z.guid({ error: 'group_ids: UUID биш' }).toLowerCase())
    .min(1, { error: 'group_ids: дор хаяж нэг бүлэг, эсвэл null' })
    .max(50, { error: 'group_ids: 50-аас олон' })
    .transform((v) => [...new Set(v)])
    .nullable(),
};
const InviteBody = z.strictObject({
  ...FIELDS,
  email: z.string().trim().toLowerCase().max(254, { error: 'email: хэт урт' }).pipe(z.email({ error: 'email: и-мэйл хаяг биш' })),
});
const UpdateBody = z
  .strictObject({
    ...FIELDS,
    status: z.enum(['active', 'disabled'], { error: 'status: active | disabled' }),
    morning_brief: z.boolean({ error: 'morning_brief: true | false' }),
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });
type Update = z.infer<typeof UpdateBody>;

const COLS = `u.id::text AS id, u.email, u.display_name, u.status, u.unit_access, u.invited_at, u.last_seen_at, u.created_at,
    u.idp_subject AS subject, u.mfa_applied, u.morning_brief, t.mfa_everyone, r.id::text AS role_id, r.name AS role_name, r.builtin AS role_builtin,
    ARRAY(SELECT rp.permission::text FROM role_permissions rp WHERE rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id) AS permissions,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) ORDER BY g.name, g.id), '[]')
       FROM user_unit_groups x JOIN unit_groups g ON g.tenant_id = x.tenant_id AND g.id = x.group_id
      WHERE x.tenant_id = u.tenant_id AND x.user_id = u.id) AS groups`;
const FROM = 'FROM users u JOIN roles r ON r.tenant_id = u.tenant_id AND r.id = u.role_id JOIN tenants t ON t.id = u.tenant_id';
const LIST_SQL = `SELECT ${COLS} ${FROM} WHERE u.tenant_id = $1 AND u.kind = 'staff' ORDER BY u.status, lower(u.display_name), u.id`;
const GET_SQL = `SELECT ${COLS} ${FROM} WHERE u.tenant_id = $1 AND u.kind = 'staff' AND u.id = $2::uuid`;
const COUNT_SQL = `SELECT count(*)::int AS n FROM users WHERE tenant_id = $1 AND kind = 'staff' AND status = 'active'`;
const ORG_SQL = 'SELECT name FROM tenants WHERE id = $1';
const INSERT_SQL = `INSERT INTO users (tenant_id, email, display_name, role_id, unit_access, invited_at, mfa_applied)
  SELECT $1, $2, $3, $4::uuid, $5, now(), t.mfa_everyone FROM tenants t WHERE t.id = $1 RETURNING id::text AS id`;
const UPDATE_SQL = `UPDATE users SET display_name = $3, role_id = $4::uuid, unit_access = $5, status = $6, mfa_applied = mfa_applied OR $7,
    morning_brief = $8::boolean, morning_brief_at = CASE WHEN $8::boolean AND NOT morning_brief THEN now() ELSE morning_brief_at END
  WHERE tenant_id = $1 AND id = $2::uuid`;
const CLEAR_GROUPS_SQL = 'DELETE FROM user_unit_groups WHERE tenant_id = $1 AND user_id = $2::uuid';
const GROUPS_SQL = `INSERT INTO user_unit_groups (tenant_id, user_id, group_id)
  SELECT g.tenant_id, $2::uuid, g.id FROM unit_groups g WHERE g.tenant_id = $1 AND g.id = ANY($3::uuid[]) RETURNING 1`;
// Энэ хооронд мөр устсан, өөр хүсэлт холбосон бол 0 мөр.
const LINK_SQL = `UPDATE users SET idp_subject = $3 WHERE tenant_id = $1 AND id = $2::uuid AND idp_subject IS NOT DISTINCT FROM $4 RETURNING 1`;
const REMOVE_SQL = `DELETE FROM users WHERE tenant_id = $1 AND id = $2::uuid AND last_seen_at IS NULL AND invited_at IS NOT NULL
  AND kind = 'staff' RETURNING 1`;
const COOLDOWN_SQL = `UPDATE users SET link_sent_at = now() WHERE tenant_id = $1 AND id = $2::uuid
  AND (link_sent_at IS NULL OR link_sent_at < now() - interval '1 minute') RETURNING 1`;
const NOT_SENT_SQL = 'UPDATE users SET link_sent_at = NULL WHERE tenant_id = $1 AND id = $2::uuid';

interface Row {
  id: string;
  email: string;
  display_name: string;
  status: 'active' | 'disabled';
  unit_access: 'all' | 'groups';
  invited_at: Date | null;
  last_seen_at: Date | null;
  created_at: Date;
  subject: string | null;
  role_id: string;
  role_name: string;
  role_builtin: string | null;
  permissions: string[];
  groups: { id: string; name: string }[];
  mfa_everyone: boolean;
  mfa_applied: boolean;
  morning_brief: boolean;
}
export interface UserView {
  id: string;
  email: string;
  display_name: string;
  role: { id: string; name: string; builtin: string | null };
  /** null — бүх машин. */
  groups: { id: string; name: string }[] | null;
  status: 'invited' | 'active' | 'disabled';
  invited_at: string | null;
  last_seen_at: string | null;
  created_at: string;
  self: boolean;
  /** Энэ хүнийг дуудагч өөрчилж чадах эсэх. */
  editable: boolean;
  mfa_required: boolean;
  /** Өглөөний товч мэдээ (ADR-0050). */
  morning_brief: boolean;
}

const pending = (r: Row): boolean => r.invited_at !== null && r.last_seen_at === null;
const view = (p: Principal, r: Row): UserView => ({
  id: r.id,
  email: r.email,
  display_name: r.display_name,
  role: { id: r.role_id, name: r.role_name, builtin: r.role_builtin },
  groups: r.unit_access === 'all' ? null : r.groups,
  status: r.status === 'disabled' ? 'disabled' : pending(r) ? 'invited' : 'active',
  invited_at: r.invited_at?.toISOString() ?? null,
  last_seen_at: r.last_seen_at?.toISOString() ?? null,
  created_at: r.created_at.toISOString(),
  self: r.id === p.userId,
  editable: r.id !== p.userId && covers(p.permissions, r.permissions),
  mfa_required: r.mfa_everyone,
  morning_brief: r.morning_brief,
});
const pgCode = (err: unknown): unknown => (typeof err === 'object' && err !== null && 'code' in err ? err.code : undefined);

@Controller('v1/users')
export class UsersController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(UserIdp) private readonly idp: UserIdp,
    @Inject(RealtimeKick) private readonly realtime: RealtimeKick,
    @Inject(DeviceSessions) private readonly sessions: DeviceSessions,
  ) {}

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: UserView[] }> {
    manage(p);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<Row>(LIST_SQL, [p.tenantId]));
    return { data: rows.map((r) => view(p, r)) };
  }

  /** `mfa`: хоёр шатлалт асаалттай эсэх; нэвтрэлтийн үйлчилгээ хариу өгөхгүй бол `null`. */
  @SupportView()
  @Get(':user_id')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('user_id') raw: string): Promise<UserView & { mfa: boolean | null }> {
    manage(p);
    const id = pathId(raw);
    const r = await this.db.withTenant(p.tenantId, (tx) => load(tx, p, id));
    const mfa = r.subject === null ? false : await this.idp.mfa(r.subject).catch(() => null);
    return { ...view(p, r), mfa };
  }

  /** Урих. `email_sent: false` — бүртгэл үүссэн ч имэйл гараагүй: «Дахин илгээх». */
  @Post()
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  async invite(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ user: UserView; email_sent: boolean }> {
    manage(p);
    const b = parse(InviteBody, body);
    let row: Row;
    try {
      row = await this.db.withTenant(p.tenantId, async (tx) => {
        const mine = await lockAsManager(tx, p);
        const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
        if ((c?.n ?? 0) >= MAX_USERS) throw new ConflictException(`Идэвхтэй хэрэглэгч ${String(MAX_USERS)}-аас олон байж болохгүй`);
        const role = await assignableRole(tx, p, mine, b.role_id);
        wholeFleet(role, b.group_ids);
        const [u] = await tx.query<{ id: string }>(INSERT_SQL, [p.tenantId, b.email, b.display_name, role.id, b.group_ids ? 'groups' : 'all']);
        if (!u) throw new Error('хэрэглэгч үүссэнгүй');
        await setGroups(tx, p, u.id, b.group_ids);
        return load(tx, p, u.id);
      });
    } catch (err) {
      if (pgCode(err) === '23505') throw new ConflictException('Ийм и-мэйлтэй хэрэглэгч байна');
      throw err;
    }
    try {
      row = { ...row, subject: await this.#account(p, row) };
    } catch (err) {
      // Бүртгэлгүй хоосон мөр үлдээхгүй. Устгаж чадахгүй бол «Дахин илгээх» гүйцээнэ.
      await this.db.withTenant(p.tenantId, (tx) => tx.query(REMOVE_SQL, [p.tenantId, row.id])).catch(() => undefined);
      throw err;
    }
    const sent = await this.#link(p, row).then(
      () => true,
      () => false,
    );
    return { user: view(p, row), email_sent: sent };
  }

  @Patch(':user_id')
  async update(@CurrentPrincipal() p: Principal, @Param('user_id') raw: string, @Body() body: unknown): Promise<UserView> {
    manage(p);
    const id = pathId(raw);
    const b = parse(UpdateBody, body);
    const plan = await this.db.withTenant(p.tenantId, (tx) => check(tx, p, id, b));
    // Эхлээд Keycloak: хамгаалалтыг нь шаардаагүй хүнд эрх нь түрүүлж очихгүй.
    if (plan.row.subject !== null) {
      if (plan.mfa) await this.idp.requireMfa(plan.row.subject);
      if (plan.enable && !(await this.idp.enable(plan.row.subject))) {
        throw new ConflictException('Нэвтрэх бүртгэл нь устсан байна. Холбоос дахин илгээнэ үү');
      }
    }
    const { before, after } = await this.db.withTenant(p.tenantId, async (tx) => {
      const now = await check(tx, p, id, b);
      if ((now.mfa && !plan.mfa) || (now.enable && !plan.enable) || now.row.subject !== plan.row.subject) {
        throw new ConflictException('Энэ хооронд өөр хүн өөрчилсөн байна. Дахин оролдоно уу');
      }
      const old = now.row;
      const access = b.group_ids === undefined ? old.unit_access : b.group_ids ? 'groups' : 'all';
      await tx.query(UPDATE_SQL, [p.tenantId, id, b.display_name ?? old.display_name, b.role_id ?? old.role_id, access, b.status ?? old.status, now.mfa, b.morning_brief ?? old.morning_brief]);
      if (b.group_ids !== undefined) {
        await tx.query(CLEAR_GROUPS_SQL, [p.tenantId, id]);
        await setGroups(tx, p, id, b.group_ids);
      }
      return { before: old, after: await load(tx, p, id) };
    });
    if (after.status === 'disabled' && before.status === 'active') {
      await Promise.all([this.realtime.disconnectQuietly(id), after.subject ? this.idp.disableQuietly(after.subject) : undefined]);
    }
    return view(p, after);
  }

  /** Урьсан ч нэг ч удаа ороогүй хүнийг хасах. Орсон хүнийг идэвхгүй болгоно: түүх нь түүн рүү заадаг. */
  @Delete(':user_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('user_id') raw: string): Promise<void> {
    manage(p);
    const id = pathId(raw);
    const subject = await this.db
      .withTenant(p.tenantId, async (tx) => {
        const r = await target(tx, p, id);
        if ((await tx.query(REMOVE_SQL, [p.tenantId, id])).length === 0) {
          throw new ConflictException('Нэвтэрч байсан хэрэглэгчийг устгахгүй, идэвхгүй болгоно');
        }
        return r.subject;
      })
      .catch((err: unknown) => {
        // Анхааруулга зэрэгт аль хэдийн оноосон.
        if (pgCode(err) === '23503') throw new ConflictException('Энэ хүнд ажил оноосон тул устгахгүй, идэвхгүй болгоно');
        throw err;
      });
    if (subject !== null) await this.idp.removeQuietly(subject);
  }

  /** Урилга, эсвэл нууц үгээ солих холбоосыг имэйлээр илгээх. */
  @Post(':user_id/send-link')
  @HttpCode(204)
  async sendLink(@CurrentPrincipal() p: Principal, @Param('user_id') raw: string): Promise<void> {
    manage(p);
    const id = pathId(raw);
    const row = await this.db.withTenant(p.tenantId, (tx) => activeTarget(tx, p, id));
    await this.#link(p, row);
  }

  /** Утсаа гээсэн: хуучин баталгаажуулах аппыг салгаж, бүх төхөөрөмжөөс гаргана. */
  @Post(':user_id/reset-mfa')
  @HttpCode(204)
  async resetMfa(@CurrentPrincipal() p: Principal, @Param('user_id') raw: string): Promise<void> {
    manage(p);
    const id = pathId(raw);
    const row = await this.db.withTenant(p.tenantId, (tx) => activeTarget(tx, p, id));
    // Эхлээд: Keycloak-ийн logout дангаараа гээгдсэн утасны access token, push-ийг зогсоохгүй.
    if (row.subject !== null) await this.sessions.endOthers({ tenantId: p.tenantId, userId: id, sub: row.subject, keep: null });
    if (row.subject === null || !(await this.idp.resetMfa(row.subject, row.mfa_everyone))) {
      throw new ConflictException('Нэвтрэх бүртгэл нь үүсээгүй байна. Холбоос дахин илгээнэ үү');
    }
  }

  /** Keycloak-д бүртгэл үүсгэж мөртэй нь холбоно. */
  async #account(p: Principal, r: Row): Promise<string> {
    const [org] = await this.db.withTenant(p.tenantId, (tx) => tx.query<{ name: string }>(ORG_SQL, [p.tenantId]));
    let subject: string;
    try {
      subject = await this.idp.create({
        email: r.email,
        name: r.display_name,
        tenantId: p.tenantId,
        organization: org?.name ?? '',
        mfa: r.mfa_everyone,
      });
    } catch (err) {
      if (err instanceof EmailTakenError) throw new ConflictException('Энэ и-мэйлээр бүртгэх боломжгүй. Өөр хаяг ашиглана уу');
      throw err;
    }
    const linked = await this.db.withTenant(p.tenantId, (tx) => tx.query(LINK_SQL, [p.tenantId, r.id, subject, r.subject]));
    if (linked.length === 0) {
      await this.idp.removeQuietly(subject);
      throw new ConflictException('Энэ хооронд өөр хүн өөрчилсөн байна. Дахин оролдоно уу');
    }
    // Бүртгэл үүсэх зуур хоёр шатлалт шаарддаг болсон бол (холбогдохоос өмнө бодлогын хэрэгжүүлэлт түүнийг олохгүй).
    const now = await this.db.withTenant(p.tenantId, (tx) => load(tx, p, r.id));
    if (now.mfa_everyone && !r.mfa_everyone) await this.idp.requireMfa(subject);
    return subject;
  }

  async #link(p: Principal, r: Row): Promise<void> {
    const allowed = await this.db.withTenant(p.tenantId, (tx) => tx.query(COOLDOWN_SQL, [p.tenantId, r.id]));
    if (allowed.length === 0) throw new HttpException('Саяхан илгээсэн. Нэг минутын дараа дахин оролдоно уу', HttpStatus.TOO_MANY_REQUESTS);
    try {
      const fresh = r.subject === null;
      const subject = r.subject ?? (await this.#account(p, r));
      const mfa = r.mfa_everyone;
      if (await this.idp.sendLink(subject, mfa && (fresh || pending(r)))) return;
      // Keycloak-аас устсан бүртгэлийг шинээр үүсгэнэ.
      if (!(await this.idp.sendLink(await this.#account(p, { ...r, subject }), mfa))) throw new ServiceUnavailableException();
    } catch (err) {
      await this.db.withTenant(p.tenantId, (tx) => tx.query(NOT_SENT_SQL, [p.tenantId, r.id])).catch(() => undefined);
      if (err instanceof HttpException && err.getStatus() < 500) throw err;
      throw new ServiceUnavailableException('Имэйл илгээж чадсангүй. Түр хүлээгээд дахин оролдоно уу');
    }
  }
}

export async function load(tx: TenantTx, p: Principal, id: string): Promise<Row> {
  const [r] = await tx.query<Row>(GET_SQL, [p.tenantId, id]);
  if (!r) throw new NotFoundException();
  return r;
}
/** Түгжээтэй, дуудагчийн өөрчилж чадах хэрэглэгч. */
export async function target(tx: TenantTx, p: Principal, id: string, mine?: readonly string[]): Promise<Row> {
  const permissions = mine ?? (await lockAsManager(tx, p));
  const r = await load(tx, p, id);
  if (r.id === p.userId) throw new ForbiddenException('Өөрийнхөө эрхийг өөрчлөх боломжгүй');
  if (!covers(permissions, r.permissions)) throw new ForbiddenException('Танаас илүү эрхтэй хэрэглэгчийг өөрчлөх боломжгүй');
  return r;
}
async function activeTarget(tx: TenantTx, p: Principal, id: string): Promise<Row> {
  const r = await target(tx, p, id);
  if (r.status !== 'active') throw new ConflictException('Эхлээд хэрэглэгчийг идэвхжүүлнэ үү');
  return r;
}

/** Өөрчлөлтийг бичихгүйгээр шалгаж, Keycloak-д юу хийхийг буцаана. */
async function check(tx: TenantTx, p: Principal, id: string, b: Update): Promise<{ row: Row; mfa: boolean; enable: boolean }> {
  const mine = await lockAsManager(tx, p);
  // Өөрийнхөө нэр, өглөөний мэдээг л өөрчилнө.
  const harmless = Object.keys(b).every((k) => k === 'display_name' || k === 'morning_brief');
  const row = id === p.userId && harmless ? await load(tx, p, id) : await target(tx, p, id, mine);
  const role = b.role_id === undefined ? null : await assignableRole(tx, p, mine, b.role_id);
  const permissions = role?.permissions ?? row.permissions;
  if (role ?? b.group_ids !== undefined) {
    wholeFleet({ permissions }, b.group_ids === undefined ? (row.unit_access === 'all' ? null : []) : b.group_ids);
  }
  const enable = b.status === 'active' && row.status === 'disabled';
  if (enable) {
    const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
    if ((c?.n ?? 0) >= MAX_USERS) throw new ConflictException(`Идэвхтэй хэрэглэгч ${String(MAX_USERS)}-аас олон байж болохгүй`);
  }
  return { row, enable, mfa: row.mfa_everyone && (enable || !row.mfa_applied) };
}

function wholeFleet(role: { permissions: readonly string[] }, groups: string[] | null): void {
  if (groups && role.permissions.includes('users.manage')) {
    throw new BadRequestException('group_ids: хэрэглэгч удирдах эрхтэй хүн бүх машиныг харах ёстой');
  }
}
async function setGroups(tx: TenantTx, p: Principal, id: string, groups: string[] | null): Promise<void> {
  if (!groups) return;
  const n = (await tx.query(GROUPS_SQL, [p.tenantId, id, groups])).length;
  if (n !== groups.length) throw new BadRequestException('group_ids: бүлэг олдсонгүй');
}
