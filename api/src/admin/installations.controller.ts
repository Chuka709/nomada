import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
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
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { PlatformDbService } from '../db/platform-db.service';
import { loginFromPhone, newInvite } from '../driver-app/invite';
import { parse, pathId } from '../drivers/shared';
import { Day, hasWork, HAS_WORK, JobFields, type JobInvite, type JobRow, type JobView, ListQuery, toView } from '../install/job-view';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';

// Дэмжлэг харилцагчийн өмнөөс суурилуулалтын ажил үүсгэнэ (ADR-0023, ADR-0016). Дүрэм, үүрэг, аудит бүгд
// platform.*_installation_job функцүүдэд (20270117000100). Token-ийг энд үүсгэж, санд зөвхөн hash-ийг өгнө.

const reason = z.string({ error: 'reason: шалтгаан' }).trim().min(3, { error: 'reason: шалтгаан 3-аас дээш тэмдэгт' }).max(1000);
const CreateBody = z.strictObject({ ...JobFields, reason }).refine(hasWork, HAS_WORK);
const ExtendBody = z.strictObject({ expires_on: Day, reason });
const InviteBody = z.strictObject({ reset_pin: z.boolean().default(false), reason });
const CancelBody = z.strictObject({ reason });
const UnitsQuery = z.object({ q: z.string({ error: 'q: машины нэр, дугаар' }).max(64) });

export interface InstallerLogin {
  id: string;
  at: string;
  /** `null` — амжилттай. */
  failure: 'credentials' | 'locked' | 'disabled' | 'other' | null;
  ip: string | null;
}
export interface AdminUnit {
  id: string;
  name: string;
  plate_number: string | null;
  type: string;
  status: string;
  device_identifier: string | null;
}

/** 22023, 55000, 54000-ийн текст нь бидний RAISE. */
function dbError(err: unknown): unknown {
  const e = err as { code?: unknown; message?: unknown };
  const text = typeof e.message === 'string' ? e.message.replace(/^\w+: /, '') : '';
  switch (e.code) {
    case '42501':
      return new ForbiddenException();
    case 'P0002':
      return new NotFoundException(text);
    case '22023':
      return new BadRequestException(text);
    case '55000':
      return new ConflictException(text);
    case '54000':
      return new HttpException(text, HttpStatus.TOO_MANY_REQUESTS);
    case '23514':
      return new BadRequestException('утга хязгаараас гадуур');
    default:
      return err;
  }
}

// Харилцагчийн хэрэглэгчийн нэрийг (`created_by`) ажилтанд харуулахгүй.
const COLUMNS = `id::text, status, over, by_support, installer_name, installer_login, note, new_unit_limit, expires_at, expires_on,
  linked, accepted_at, detached_at, closed_at, created_at, NULL AS created_by, result_note, finished_units, invite_expires_at, units`;
const LIST_SQL = `SELECT ${COLUMNS} FROM platform.list_installation_jobs($1, $2, $3, $4, $5)`;
const ONE_SQL = `SELECT ${COLUMNS} FROM platform.get_installation_job($1, $2, $3)`;

@Controller('admin/v1/tenants/:tenant_id')
export class InstallationsController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

  /** Машиныг нэр, улсын дугаараар: ажил үүсгэх, төхөөрөмж оноход id хэрэгтэй. 50 хүртэл. */
  @Get('units')
  @RequireStaff('installations.manage')
  @Header('Cache-Control', 'no-store')
  async units(@CurrentStaff() staff: StaffPrincipal, @Param('tenant_id') rawTenant: string, @Query() query: unknown): Promise<{ items: AdminUnit[] }> {
    const tenant = pathId(rawTenant);
    const { q } = parse(UnitsQuery, query);
    const items = await this.#query<AdminUnit>(
      'SELECT id::text, name, plate_number, type, status, device_identifier FROM platform.search_units($1, $2, $3)',
      [staff.staffId, tenant, q],
    );
    return { items };
  }

  @Get('installation-jobs')
  @RequireStaff('installations.manage')
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentStaff() staff: StaffPrincipal,
    @Param('tenant_id') rawTenant: string,
    @Query() query: unknown,
  ): Promise<{ data: JobView[]; next_after: string | null }> {
    const tenant = pathId(rawTenant);
    const q = parse(ListQuery, query);
    const rows = await this.#query<JobRow>(LIST_SQL, [
      staff.staffId,
      tenant,
      q.status === 'open',
      q.after ?? null,
      q.limit + 1,
    ]);
    const page = rows.slice(0, q.limit);
    return { data: page.map(toView), next_after: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null };
  }

  @Post('installation-jobs')
  @HttpCode(201)
  @RequireStaff('installations.manage')
  @Header('Cache-Control', 'no-store')
  async create(
    @CurrentStaff() staff: StaffPrincipal,
    @Param('tenant_id') rawTenant: string,
    @Body() body: unknown,
  ): Promise<{ job: JobView; invite: JobInvite }> {
    const tenant = pathId(rawTenant);
    const b = parse(CreateBody, body);
    const login = loginFromPhone(b.installer_phone);
    if (!login) throw new BadRequestException('installer_phone: утасны дугаар буруу');
    const { token, hash } = newInvite(tenant, 'ins');
    const [made] = await this.#query<{ id: string }>(
      'SELECT platform.create_installation_job($1, $2, $3, $4, $5::uuid[], $6, $7, $8::date, $9, $10)::text AS id',
      [staff.staffId, tenant, b.installer_name, login, b.unit_ids, b.new_unit_limit, b.note ?? null, b.expires_on, hash, b.reason],
    );
    if (!made) throw new Error('ажил үүссэнгүй');
    const job = await this.#one(staff, tenant, made.id);
    if (!job.invite_expires_at) throw new ConflictException('Ажлын холбоос энэ хооронд өөрчлөгдсөн. Жагсаалтаас шалгана уу');
    return { job, invite: { token, expires_at: job.invite_expires_at } };
  }

  @Patch('installation-jobs/:job_id')
  @RequireStaff('installations.manage')
  @Header('Cache-Control', 'no-store')
  async extend(
    @CurrentStaff() staff: StaffPrincipal,
    @Param('tenant_id') rawTenant: string,
    @Param('job_id') rawJob: string,
    @Body() body: unknown,
  ): Promise<JobView> {
    const [tenant, job] = [pathId(rawTenant), pathId(rawJob)];
    const b = parse(ExtendBody, body);
    await this.#query('SELECT platform.extend_installation_job($1, $2, $3, $4::date, $5)', [staff.staffId, tenant, job, b.expires_on, b.reason]);
    return this.#one(staff, tenant, job);
  }

  /** Шинэ холбоос: өмнөх нь хүчингүй. */
  @Post('installation-jobs/:job_id/invite')
  @HttpCode(201)
  @RequireStaff('installations.manage')
  @Header('Cache-Control', 'no-store')
  async invite(
    @CurrentStaff() staff: StaffPrincipal,
    @Param('tenant_id') rawTenant: string,
    @Param('job_id') rawJob: string,
    @Body() body: unknown,
  ): Promise<JobInvite> {
    const [tenant, job] = [pathId(rawTenant), pathId(rawJob)];
    const b = parse(InviteBody, body);
    const { token, hash } = newInvite(tenant, 'ins');
    const [r] = await this.#query<{ at: Date }>('SELECT platform.invite_installer($1, $2, $3, $4, $5, $6) AS at', [
      staff.staffId,
      tenant,
      job,
      hash,
      b.reset_pin,
      b.reason,
    ]);
    if (!r) throw new Error('холбоос үүссэнгүй');
    return { token, expires_at: r.at.toISOString() };
  }

  @Post('installation-jobs/:job_id/cancel')
  @HttpCode(204)
  @RequireStaff('installations.manage')
  async cancel(
    @CurrentStaff() staff: StaffPrincipal,
    @Param('tenant_id') rawTenant: string,
    @Param('job_id') rawJob: string,
    @Body() body: unknown,
  ): Promise<void> {
    const [tenant, job] = [pathId(rawTenant), pathId(rawJob)];
    const b = parse(CancelBody, body);
    await this.#query('SELECT platform.cancel_installation_job($1, $2, $3, $4)', [staff.staffId, tenant, job, b.reason]);
  }

  /** Ажлын суурилуулагчийн сүүлийн 50 нэвтрэлт, 90 хоног. Харилцагчид харагдахгүй: бусад байгууллагад ажилласныг илчилнэ. */
  @Get('installation-jobs/:job_id/logins')
  @RequireStaff('installations.manage')
  @Header('Cache-Control', 'no-store')
  async logins(
    @CurrentStaff() staff: StaffPrincipal,
    @Param('tenant_id') rawTenant: string,
    @Param('job_id') rawJob: string,
  ): Promise<{ data: InstallerLogin[] }> {
    const [tenant, job] = [pathId(rawTenant), pathId(rawJob)];
    const rows = await this.#query<Omit<InstallerLogin, 'at'> & { at: Date }>(
      'SELECT id::text, at, failure, ip FROM platform.installer_logins($1, $2, $3)',
      [staff.staffId, tenant, job],
    );
    return { data: rows.map((r) => ({ ...r, at: r.at.toISOString() })) };
  }

  async #one(staff: StaffPrincipal, tenant: string, job: string): Promise<JobView> {
    const [r] = await this.#query<JobRow>(ONE_SQL, [staff.staffId, tenant, job]);
    if (!r) throw new NotFoundException();
    return toView(r);
  }

  async #query<T extends object>(sql: string, values: unknown[]): Promise<T[]> {
    try {
      return await this.db.query<T>(sql, values);
    } catch (err) {
      throw dbError(err);
    }
  }
}
