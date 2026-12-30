import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject,
  NotFoundException, Param, Post, Put, UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { Uuid } from '../alerts/rule-schema';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';

// OpenAPI `listReportSchedules` … `leaveReportSchedule` (M03, ADR-0020 §5). Эрх — `reports.view`. Өөр хүнд илгээх, бусдын
// хуваарийг өөрчлөх нь `users.manage`; бусад хүн зөвхөн өөртөө. Тайланг хүлээн авагч бүрийн эрхээр гаргадаг.

export const MAX_SCHEDULES = 50;
export const MAX_RECIPIENTS = 20;
// Хүлээн авагчийн сүүлийн илгээлт: захиалагдаагүй шалтгаан, эсвэл сүүлийн тайлангийн төлөв.
const LIST_SQL = `SELECT s.id::text AS id, s.template_id::text AS template_id, t.name AS template_name, s.frequency, s.weekday,
    s.month_day, s.hour, n.timezone, s.enabled, s.next_run_at, s.last_run_at, s.created_by::text AS created_by, a.display_name AS author,
    (SELECT coalesce(json_agg(json_build_object('id', u.id, 'name', u.display_name,
              'state', CASE WHEN c.last_error IS NOT NULL OR r.status IN ('failed', 'cancelled') OR r.mail_state = 'failed' THEN 'failed'
                            WHEN r.mail_state = 'sent' THEN 'sent' WHEN r.id IS NOT NULL THEN 'pending' END,
              'error', coalesce(c.last_error, CASE WHEN r.status = 'cancelled' THEN 'cancelled' END, r.error, r.mail_error))
              ORDER BY u.display_name, u.id), '[]')
       FROM report_schedule_recipients c JOIN users u ON u.tenant_id = c.tenant_id AND u.id = c.user_id
       LEFT JOIN LATERAL (SELECT x.id, x.status, x.error, x.mail_state, x.mail_error FROM report_runs x
                           WHERE x.tenant_id = c.tenant_id AND x.schedule_id = c.schedule_id AND x.created_by = c.user_id
                           ORDER BY x.created_at DESC LIMIT 1) r ON true
      WHERE c.tenant_id = s.tenant_id AND c.schedule_id = s.id) AS recipients
  FROM report_schedules s JOIN report_templates t ON t.tenant_id = s.tenant_id AND t.id = s.template_id
  JOIN tenants n ON n.id = s.tenant_id
  LEFT JOIN users a ON a.tenant_id = s.tenant_id AND a.id = s.created_by
 WHERE s.tenant_id = $1 AND ($2::uuid IS NULL OR s.id = $2::uuid)
   AND ($4 OR s.created_by = $3::uuid OR EXISTS (
         SELECT 1 FROM report_schedule_recipients m WHERE m.tenant_id = s.tenant_id AND m.schedule_id = s.id AND m.user_id = $3::uuid))
 ORDER BY lower(t.name), s.created_at, s.id`;
const LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtextextended('report_schedules:' || $1, 0))`;
const COUNT_SQL = 'SELECT count(*)::int AS n FROM report_schedules WHERE tenant_id = $1';
const NEXT = `app.next_report_time($3::text, $4::int, $5::int, $6::int, (SELECT timezone FROM tenants WHERE id = $1), now())`;
const INSERT_SQL = `INSERT INTO report_schedules (tenant_id, template_id, frequency, weekday, month_day, hour, enabled, next_run_at, created_by)
  VALUES ($1, $2, $3::text, $4::int, $5::int, $6::int, $7, ${NEXT}, $8) RETURNING id::text AS id`;
const UPDATE_SQL = `UPDATE report_schedules SET template_id = $2, frequency = $3::text, weekday = $4::int, month_day = $5::int, hour = $6::int, enabled = $7,
    next_run_at = ${NEXT} WHERE tenant_id = $1 AND id = $8::uuid`;
const DELETE_SQL = 'DELETE FROM report_schedules WHERE tenant_id = $1 AND id = $2::uuid';
const TEMPLATE_SQL = 'SELECT 1 FROM report_templates WHERE tenant_id = $1 AND id = $2::uuid';
const DROP_SQL = 'DELETE FROM report_schedule_recipients WHERE tenant_id = $1 AND schedule_id = $2::uuid AND user_id <> ALL ($3::uuid[])';
const ADD_SQL = `INSERT INTO report_schedule_recipients (tenant_id, schedule_id, user_id)
  SELECT $1, $2::uuid, x FROM unnest($3::uuid[]) x ON CONFLICT DO NOTHING`;
const LEAVE_SQL = 'DELETE FROM report_schedule_recipients WHERE tenant_id = $1 AND schedule_id = $2::uuid AND user_id = $3 RETURNING 1';
// Тайлан үзэх эрхтэй идэвхтэй хүн.
const PEOPLE_SQL = `SELECT u.id::text AS id, u.display_name AS name, u.email FROM users u
    JOIN role_permissions rp ON rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id AND rp.permission = 'reports.view'
   WHERE u.tenant_id = $1 AND u.status = 'active' AND u.kind = 'staff' AND ($3 OR u.id = $2::uuid) ORDER BY u.display_name, u.id LIMIT 1000`;

const Body_ = z
  .strictObject({
    template_id: Uuid,
    frequency: z.enum(['daily', 'weekly', 'monthly'], { error: 'frequency: daily, weekly, monthly' }),
    weekday: z.int().min(1).max(7, { error: 'weekday: 1 (Даваа) – 7' }).nullable().default(null),
    month_day: z.int().min(1).max(28, { error: 'month_day: 1–28' }).nullable().default(null),
    hour: z.int().min(0).max(23, { error: 'hour: 0–23' }),
    enabled: z.boolean().default(true),
    recipient_ids: z
      .array(Uuid)
      .min(1, { error: 'recipient_ids: дор хаяж нэг хүлээн авагч' })
      .max(MAX_RECIPIENTS, { error: `recipient_ids: ${String(MAX_RECIPIENTS)}-оос олон` })
      .transform((v) => [...new Set(v)]),
  })
  .refine((b) => (b.frequency === 'weekly') === (b.weekday !== null), { error: 'weekday: зөвхөн weekly үед, заавал' })
  .refine((b) => (b.frequency === 'monthly') === (b.month_day !== null), { error: 'month_day: зөвхөн monthly үед, заавал' });
type Input = z.infer<typeof Body_>;

interface ScheduleRow {
  id: string;
  template_id: string;
  template_name: string;
  frequency: 'daily' | 'weekly' | 'monthly';
  weekday: number | null;
  month_day: number | null;
  hour: number;
  timezone: string;
  enabled: boolean;
  next_run_at: Date;
  last_run_at: Date | null;
  created_by: string | null;
  author: string | null;
  recipients: { id: string; name: string; state: 'sent' | 'pending' | 'failed' | null; error: string | null }[];
}
export interface ScheduleView extends Omit<ScheduleRow, 'created_by' | 'next_run_at' | 'last_run_at'> {
  /** null — унтраасан. */
  next_run_at: string | null;
  last_run_at: string | null;
  can_edit: boolean;
  /** Би хүлээн авагч. */
  mine: boolean;
}
interface Person {
  id: string;
  name: string;
  email: string;
  me: boolean;
}
const manages = (p: Principal): boolean => p.permissions.includes('users.manage');
const view = ({ created_by, ...r }: ScheduleRow, p: Principal): ScheduleView => ({
  ...r,
  next_run_at: r.enabled ? r.next_run_at.toISOString() : null,
  last_run_at: r.last_run_at?.toISOString() ?? null,
  can_edit: created_by === p.userId || manages(p),
  mine: r.recipients.some((x) => x.id === p.userId),
});
function parse(input: unknown): Input {
  const r = Body_.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function scheduleId(raw: string): string {
  const id = z.uuid().safeParse(raw);
  if (!id.success) throw new BadRequestException('schedule_id: UUID биш');
  return id.data;
}

@NeedsModule('reports')
@Controller('v1/reports')
export class ReportSchedulesController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('reports.view')) throw new ForbiddenException();
  }

  @SupportView()
  @Get('recipients')
  @Header('Cache-Control', 'no-store')
  async recipients(@CurrentPrincipal() p: Principal): Promise<{ data: Person[] }> {
    ReportSchedulesController.allow(p);
    const data = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Omit<Person, 'me'>>(PEOPLE_SQL, [p.tenantId, p.userId, manages(p)]),
    );
    return { data: data.map((x) => ({ ...x, me: x.id === p.userId })) };
  }

  @SupportView()
  @Get('schedules')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: ScheduleView[] }> {
    ReportSchedulesController.allow(p);
    const rows = await this.db.withTenant(p.tenantId, (tx) => this.find(tx, p, null));
    return { data: rows.map((r) => view(r, p)) };
  }

  @Post('schedules')
  @HttpCode(201)
  async create(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<ScheduleView> {
    ReportSchedulesController.allow(p);
    const b = parse(body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(LOCK_SQL, [p.tenantId]);
      const [c] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId]);
      if ((c?.n ?? 0) >= MAX_SCHEDULES) throw new ConflictException(`Хуваарь ${String(MAX_SCHEDULES)}-аас олон байж болохгүй`);
      await this.check(tx, p, b, []);
      const [row] = await tx.query<{ id: string }>(INSERT_SQL, [
        p.tenantId, b.template_id, b.frequency, b.weekday, b.month_day, b.hour, b.enabled, p.userId,
      ]);
      if (!row) throw new Error('хуваарь үүссэнгүй');
      await tx.query(ADD_SQL, [p.tenantId, row.id, b.recipient_ids]);
      return view(await this.load(tx, p, row.id), p);
    });
  }

  @Put('schedules/:schedule_id')
  async update(@CurrentPrincipal() p: Principal, @Param('schedule_id') raw: string, @Body() body: unknown): Promise<ScheduleView> {
    ReportSchedulesController.allow(p);
    const id = scheduleId(raw);
    const b = parse(body);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await tx.query(LOCK_SQL, [p.tenantId]);
      const old = await this.editable(tx, p, id);
      await this.check(tx, p, b, old.recipients.map((r) => r.id));
      await tx.query(UPDATE_SQL, [p.tenantId, b.template_id, b.frequency, b.weekday, b.month_day, b.hour, b.enabled, id]);
      await tx.query(DROP_SQL, [p.tenantId, id, b.recipient_ids]);
      await tx.query(ADD_SQL, [p.tenantId, id, b.recipient_ids]);
      return view(await this.load(tx, p, id), p);
    });
  }

  @Delete('schedules/:schedule_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('schedule_id') raw: string): Promise<void> {
    ReportSchedulesController.allow(p);
    const id = scheduleId(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await this.editable(tx, p, id);
      await tx.query(DELETE_SQL, [p.tenantId, id]);
    });
  }

  /** Өөрийгөө хүлээн авагчаас хасна: админ нэмсэн ч татгалзаж болно. */
  @Delete('schedules/:schedule_id/recipients/me')
  @HttpCode(204)
  async leave(@CurrentPrincipal() p: Principal, @Param('schedule_id') raw: string): Promise<void> {
    ReportSchedulesController.allow(p);
    const id = scheduleId(raw);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query(LEAVE_SQL, [p.tenantId, id, p.userId]));
    if (rows.length === 0) throw new NotFoundException();
  }

  private find(tx: TenantTx, p: Principal, id: string | null): Promise<ScheduleRow[]> {
    return tx.query<ScheduleRow>(LIST_SQL, [p.tenantId, id, p.userId, manages(p)]);
  }
  private async load(tx: TenantTx, p: Principal, id: string): Promise<ScheduleRow> {
    const [row] = await this.find(tx, p, id);
    if (!row) throw new NotFoundException();
    return row;
  }
  private async editable(tx: TenantTx, p: Principal, id: string): Promise<ScheduleRow> {
    const row = await this.load(tx, p, id);
    if (row.created_by !== p.userId && !manages(p)) throw new ForbiddenException('Хуваарийг зохиогч эсвэл админ өөрчилнө');
    return row;
  }
  private async check(tx: TenantTx, p: Principal, b: Input, current: readonly string[]): Promise<void> {
    if ((await tx.query(TEMPLATE_SQL, [p.tenantId, b.template_id])).length === 0) {
      throw new UnprocessableEntityException('Сонгосон загвар олдсонгүй');
    }
    const added = b.recipient_ids.filter((x) => !current.includes(x));
    if (added.length === 0) return;
    if (!manages(p) && added.some((x) => x !== p.userId)) {
      throw new ForbiddenException('Өөр хүнд илгээх хуваарийг хэрэглэгч удирдах эрхтэй хүн тохируулна');
    }
    const people = await tx.query<{ id: string }>(PEOPLE_SQL, [p.tenantId, p.userId, manages(p)]);
    const ok = new Set(people.map((x) => x.id));
    if (added.some((x) => !ok.has(x))) throw new UnprocessableEntityException('Хүлээн авагчийн зарим нь олдсонгүй эсвэл тайлан үзэх эрхгүй');
  }
}
