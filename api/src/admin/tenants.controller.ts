import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { BUILTIN_ROLES } from '../access/builtin-roles';
import { MODULES } from '../access/modules';
import { PlatformDbService } from '../db/platform-db.service';
import { EmailTakenError, UserIdp } from '../idp/user-idp';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';

// Харилцагч (tenant)-ийн удирдлага (M09, docs/07 «Харилцагч»). Бүх үйлдэл platform.*_tenant функцээр
// (20261221000100): үүрэг дахин шалгагдана, өөрчлөлт бүр аудиттай. unit_limit-ийг сан өөрөө мөрдүүлнэ.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const TENANT_STATUSES = ['active', 'soft_blocked', 'suspended'] as const;

const name = z.string().trim().min(1).max(200);
const unitLimit = z.number().int().min(0).max(1_000_000);
const reason = z.string().trim().min(3).max(1000);

const CreateBody = z.strictObject({
  name,
  unit_limit: unitLimit,
  timezone: z
    .string()
    .regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/)
    .max(64)
    .optional(),
  /** Гэрээнд орсон модулиуд. Хоосон — зөвхөн үндсэн хэсэг. */
  modules: z.array(z.enum(MODULES)).max(MODULES.length),
  reason,
});

const UpdateBody = z
  .strictObject({
    name: name.optional(),
    unit_limit: unitLimit.optional(),
    status: z.enum(TENANT_STATUSES).optional(),
    reason,
  })
  .refine((b) => b.name !== undefined || b.unit_limit !== undefined || b.status !== undefined, {
    error: 'name, unit_limit, status-ийн аль нэг',
  });

const OwnerBody = z.strictObject({
  email: z.string().trim().toLowerCase().max(254).pipe(z.email()),
  name,
  reason,
});

const OwnerMfaBody = OwnerBody.pick({ email: true, reason: true });
const ReasonBody = z.strictObject({ reason });
/** Байгууллагын нэрийг ажилтан өөрөө бичнэ: сан яг таарахыг шалгана. */
const PurgeBody = z.strictObject({ name, reason });

export interface AdminClosing {
  tenant_id: string;
  tenant_name: string;
  state: 'waiting' | 'confirmed' | 'running' | 'done';
  /** Хугацаа нь болсон, батлахад бэлэн. */
  ready: boolean;
  closed_at: Date;
  purge_after: Date;
  /** Эзэнд бэлдсэн сүүлийн татах багц. Устгасны дараа `null`. */
  exported_at: Date | null;
  draft_invoices: number;
  confirmed_by: string | null;
  confirmed_at: Date | null;
  /** Сүүлийн оролдлого зогссон алхам; автоматаар дахин оролдоно. */
  error: string | null;
  counts: { rows: Record<string, number>; files?: number; accounts?: number; positions?: number; raw_packets?: number; device_connections?: number };
  finished_at: Date | null;
  mails: Partial<Record<'closed' | 'reminder' | 'deleted', { sent: number; failed: number; pending: number }>>;
}

export interface AdminDataExport {
  id: string;
  by_staff: boolean;
  status: 'queued' | 'running' | 'ready' | 'failed' | 'expired';
  units_done: number;
  units_total: number;
  bytes: number | null;
  created_at: Date;
  finished_at: Date | null;
  expires_at: Date | null;
  links: { email: string; state: 'pending' | 'sent' | 'failed' | 'skipped' }[];
}

export interface AdminTenant {
  id: string;
  name: string;
  status: (typeof TENANT_STATUSES)[number];
  unit_limit: number;
  timezone: string;
  units: number;
  active_devices: number;
  created_at: string;
}

const RuleLimitBody = z.strictObject({
  /** null — машины тооноос тооцдог үндсэн хязгаар. */
  limit: z.number().int().min(0).max(10_000_000).nullable(),
  reason: z.string().trim().min(3).max(1000),
});

export interface AdminTenantDetail extends AdminTenant {
  /** Анхааруулгын дүрмийн ачаалал. */
  rule_load: { cost: number; limit: number; custom: boolean; rules: number };
  owners: { name: string; email: string | null; status: string; joined: boolean }[];
  /** Төлбөрийн бүртгэл: сар бүр тоологдсон машин, шинэ нь эхэндээ, 12 хүртэл. */
  months: { month: string; units: number }[];
}

export interface TenantHistoryItem {
  id: string;
  at: string;
  staff_name: string;
  action: string;
  object_id: string | null;
  reason: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
}

const HistoryQuery = z.object({
  before: z.string().regex(/^[1-9]\d{0,17}$/).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

interface TenantRow {
  id: string;
  name: string;
  status: AdminTenant['status'];
  unit_limit: number;
  timezone: string;
  units: number;
  active_devices: number;
  created_at: Date;
}

function issues(err: z.ZodError): string {
  return err.issues.map((i) => i.path.join('.') || i.message).join(', ');
}

/** Сангийн алдааг HTTP болгоно. 22023-ийн текст нь бидний RAISE (оролтын тайлбар). */
function dbError(err: unknown): unknown {
  const e = err as { code?: unknown; message?: unknown };
  switch (e.code) {
    case '42501':
      return new ForbiddenException();
    case 'P0002':
      return new NotFoundException('харилцагч олдсонгүй');
    case '22023':
      return new BadRequestException(typeof e.message === 'string' ? e.message.replace(/^\w+: /, '') : '');
    case '23514':
      return new BadRequestException('утга хязгаараас гадуур');
    case '55000':
      if (typeof e.message === 'string' && e.message.startsWith('closing: ')) return new ConflictException(e.message.slice(9));
      return new ConflictException('байгууллага аль хэдийн эзэнтэй');
    case '54000':
      return new ConflictException('сүүлийн 7 хоногт 3 багц бэлдсэн');
    case '23505':
      return new ConflictException();
    default:
      return err;
  }
}

@Controller('admin/v1/tenants')
export class TenantsController {
  constructor(
    @Inject(PlatformDbService) private readonly db: PlatformDbService,
    @Inject(UserIdp) private readonly idp: UserIdp,
  ) {}

  @Get()
  @RequireStaff('tenants.view')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentStaff() staff: StaffPrincipal): Promise<{ items: AdminTenant[] }> {
    try {
      const rows = await this.db.query<TenantRow>(
        `SELECT id::text, name, status, unit_limit, timezone, units, active_devices, created_at
           FROM platform.list_tenants($1)`,
        [staff.staffId],
      );
      return { items: rows.map((r) => ({ ...r, created_at: r.created_at.toISOString() })) };
    } catch (err) {
      throw dbError(err);
    }
  }

  /** Гэрээ зогссон байгууллагууд, устгах өдрөөр. */
  @Get('closings')
  @RequireStaff('tenants.view')
  @Header('Cache-Control', 'no-store')
  async closings(@CurrentStaff() staff: StaffPrincipal): Promise<{ items: AdminClosing[] }> {
    try {
      return {
        items: await this.db.query<AdminClosing>(
          `SELECT tenant_id::text, tenant_name, state, state = 'waiting' AND purge_after <= now() AS ready, closed_at, purge_after, exported_at,
                  draft_invoices, confirmed_by, confirmed_at, error, counts, finished_at, mails
             FROM platform.tenant_closings($1)`,
          [staff.staffId],
        ),
      };
    } catch (err) {
      throw dbError(err);
    }
  }

  /** Бүх өгөгдлийг бүрмөсөн устгахыг батална. Буцаах боломжгүй; `purge` процесс гүйцэтгэнэ. */
  @Post(':id/purge')
  @HttpCode(202)
  @RequireStaff('tenants.purge')
  async purge(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<void> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    const parsed = PurgeBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(issues(parsed.error));
    try {
      await this.db.query('SELECT platform.confirm_tenant_purge($1, $2, $3, $4)', [staff.staffId, id, parsed.data.name, parsed.data.reason]);
    } catch (err) {
      throw dbError(err);
    }
  }

  @Get(':id')
  @RequireStaff('tenants.view')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string): Promise<AdminTenantDetail> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    try {
      const [row] = await this.db.query<TenantRow & Pick<AdminTenantDetail, 'owners' | 'months'>>(
        `SELECT id::text, name, status, unit_limit, timezone, units, active_devices, created_at, owners, months
           FROM platform.get_tenant($1, $2)`,
        [staff.staffId, id],
      );
      if (!row) throw new NotFoundException('харилцагч олдсонгүй');
      const [load] = await this.db.query<AdminTenantDetail['rule_load']>(
        `SELECT cost::float8 AS cost, cost_limit AS "limit", custom, rules FROM platform.tenant_rule_load($1, $2)`,
        [staff.staffId, id],
      );
      if (!load) throw new Error('tenant_rule_load хоосон');
      return { ...row, created_at: row.created_at.toISOString(), rule_load: load };
    } catch (err) {
      throw dbError(err);
    }
  }

  /** Анхааруулгын дүрмийн ачааллын хязгаар: тусгай тоо эсвэл null бол үндсэн. */
  @Put(':id/rule-limit')
  @HttpCode(204)
  @RequireStaff('tenants.update')
  async ruleLimit(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<void> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    const parsed = RuleLimitBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(issues(parsed.error));
    try {
      await this.db.query('SELECT platform.set_tenant_rule_limit($1, $2, $3, $4)', [staff.staffId, id, parsed.data.limit, parsed.data.reason]);
    } catch (err) {
      throw dbError(err);
    }
  }

  /** Манай ажилтны хийсэн өөрчлөлт, шалтгаантай (platform.audit_log). */
  @Get(':id/history')
  @RequireStaff('tenants.view')
  @Header('Cache-Control', 'no-store')
  async history(
    @CurrentStaff() staff: StaffPrincipal,
    @Param('id') id: string,
    @Query() query: unknown,
  ): Promise<{ items: TenantHistoryItem[]; next_before: string | null }> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    const parsed = HistoryQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(issues(parsed.error));
    const { before, limit } = parsed.data;
    try {
      const rows = await this.db.query<Omit<TenantHistoryItem, 'at'> & { at: Date }>(
        `SELECT id::text, at, staff_name, action, object_id, reason, before, after
           FROM platform.tenant_history($1, $2, $3::bigint, $4)`,
        [staff.staffId, id, before ?? null, limit + 1],
      );
      const items = rows.slice(0, limit).map((r) => ({ ...r, at: r.at.toISOString() }));
      return { items, next_before: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
    } catch (err) {
      throw dbError(err);
    }
  }

  @Post()
  @HttpCode(201)
  @RequireStaff('tenants.create')
  async create(@CurrentStaff() staff: StaffPrincipal, @Body() body: unknown): Promise<{ id: string }> {
    const parsed = CreateBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(issues(parsed.error));
    const b = parsed.data;
    try {
      const [row] = await this.db.query<{ id: string }>(
        'SELECT platform.create_tenant($1, $2, $3, $4, $5::text[], $6)::text AS id',
        [staff.staffId, b.name, b.unit_limit, b.timezone ?? null, b.modules, b.reason],
      );
      if (!row) throw new Error('create_tenant хоосон');
      return { id: row.id };
    } catch (err) {
      throw dbError(err);
    }
  }

  /**
   * Анхны эзнийг урих. Нэвтэрч амжаагүй бол дахин дуудахад өмнөх урилгыг солино; эзэн нэвтэрсэн бол 409.
   * `email_sent: false` — бүртгэл үүссэн ч имэйл гараагүй: дахин дуудна.
   */
  @Post(':id/owner')
  @HttpCode(201)
  @RequireStaff('tenants.invite_owner')
  async inviteOwner(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<{ user_id: string; email_sent: boolean }> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    const parsed = OwnerBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(issues(parsed.error));
    const b = parsed.data;
    try {
      const [row] = await this.db.query<{ user_id: string; organization: string; stale: string[] }>(
        'SELECT user_id::text, organization, stale FROM platform.invite_owner($1, $2, $3, $4, $5::jsonb, $6)',
        [staff.staffId, id, b.email, b.name, JSON.stringify(BUILTIN_ROLES), b.reason],
      );
      if (!row) throw new Error('invite_owner хоосон');
      for (const s of row.stale) await this.idp.removeQuietly(s);
      const subject = await this.idp.create({ email: b.email, name: b.name, tenantId: id, organization: row.organization, mfa: false });
      const [linked] = await this.db.query<{ ok: boolean }>('SELECT platform.link_owner($1, $2, $3, $4) AS ok', [staff.staffId, id, row.user_id, subject]);
      if (!linked?.ok) {
        await this.idp.removeQuietly(subject);
        throw new ConflictException('Урилга энэ хооронд солигдсон');
      }
      const sent = await this.idp.sendLink(subject, false).catch(() => false);
      return { user_id: row.user_id, email_sent: sent };
    } catch (err) {
      if (err instanceof EmailTakenError) throw new ConflictException('и-мэйл өөр байгууллагад бүртгэлтэй');
      throw dbError(err);
    }
  }

  /**
   * Утсаа гээсэн эзэн (ADR-0038): өөрийг нь сэргээх хүн байгууллагад нь байхгүй байж болно. Апп салж, гарна; нууц үг, аппаа дахин
   * тохируулах холбоос бүртгэлтэй и-мэйл рүү нь очно. Сан эхэлж бүртгэнэ: Keycloak тасарвал оролдлого нь үлдэж, дахин дуудна.
   */
  @Post(':id/owner/reset-mfa')
  @HttpCode(200)
  @RequireStaff('tenants.invite_owner')
  async resetOwnerMfa(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<{ email_sent: boolean }> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    const parsed = OwnerMfaBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(issues(parsed.error));
    const b = parsed.data;
    try {
      const [row] = await this.db.query<{ subject: string }>('SELECT platform.reset_owner_mfa($1, $2, $3, $4) AS subject', [staff.staffId, id, b.email, b.reason]);
      if (!row) throw new Error('reset_owner_mfa хоосон');
      if (!(await this.idp.resetMfa(row.subject, true))) throw new ConflictException('Нэвтрэх бүртгэл нь устсан байна');
      return { email_sent: await this.idp.sendLink(row.subject, true).catch(() => false) };
    } catch (err) {
      throw dbError(err);
    }
  }

  /** Байгууллагын татах багцууд ба холбоосын и-мэйл, шинэ нь эхэндээ. */
  @Get(':id/data-exports')
  @RequireStaff('data_exports.send')
  @Header('Cache-Control', 'no-store')
  async dataExports(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string): Promise<{ items: AdminDataExport[] }> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    try {
      return {
        items: await this.db.query<AdminDataExport>(
          `SELECT id::text, by_staff, status, units_done, units_total, bytes::float8 AS bytes, created_at, finished_at, expires_at, links
             FROM platform.data_exports($1, $2)`,
          [staff.staffId, id],
        ),
      };
    } catch (err) {
      throw dbError(err);
    }
  }

  /** Эзэнд татах холбоос и-мэйлээр: бэлэн багц байвал шууд (`sent`), үгүй бол бэлдээд (`preparing`). */
  @Post(':id/data-exports')
  @HttpCode(202)
  @RequireStaff('data_exports.send')
  async sendDataExport(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<{ result: 'sent' | 'preparing' }> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    const parsed = ReasonBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(issues(parsed.error));
    try {
      const [row] = await this.db.query<{ result: 'sent' | 'preparing' }>('SELECT platform.send_data_export($1, $2, $3) AS result', [
        staff.staffId, id, parsed.data.reason,
      ]);
      if (!row) throw new Error('send_data_export хоосон');
      return row;
    } catch (err) {
      throw dbError(err);
    }
  }

  @Patch(':id')
  @HttpCode(204)
  @RequireStaff('tenants.update')
  async update(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<void> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    const parsed = UpdateBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(issues(parsed.error));
    const b = parsed.data;
    try {
      await this.db.query('SELECT platform.update_tenant($1, $2, $3, $4, $5, $6)', [
        staff.staffId,
        id,
        b.name ?? null,
        b.unit_limit ?? null,
        b.status ?? null,
        b.reason,
      ]);
    } catch (err) {
      throw dbError(err);
    }
  }
}
