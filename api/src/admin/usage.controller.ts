import { BadRequestException, Controller, ForbiddenException, Get, Header, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { PlatformDbService } from '../db/platform-db.service';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';

// Байгууллагын хэрэглээ (M09): өдрийн дүнг `reports` процесс цаг тутам бичнэ (api/src/usage). Зөвхөн манай ажилтанд.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const Days = z.object({ days: z.coerce.number().int().min(1).max(400).default(30) });

interface Counts {
  /** Төхөөрөмжөөс ирсэн багц: нэгд хэд хэдэн байршил байж болно. */
  messages: number;
  reports: number;
  api_requests: number;
  alert_emails: number;
  alert_telegrams: number;
  alert_pushes: number;
  webhooks: number;
}
export interface AdminUsageDay extends Counts {
  /** Улаанбаатарын өдөр. Сүүлийнх нь өнөөдөр, дуусаагүй. */
  day: string;
  /** Мессеж илгээсэн машин. */
  units: number;
}
export interface AdminUsageTenant extends Counts {
  tenant_id: string;
  name: string;
  status: string;
  /** Мессеж илгээсэн машин-өдрийн нийлбэр. */
  unit_days: number;
}

// bigint-ийг float8 болгоно: 2^53-аас хол бага.
const COUNTS_SQL = `messages::float8 AS messages, reports::float8 AS reports, api_requests::float8 AS api_requests,
  alert_emails::float8 AS alert_emails, alert_telegrams::float8 AS alert_telegrams, alert_pushes::float8 AS alert_pushes,
  webhooks::float8 AS webhooks`;
const DAYS_SQL = `SELECT day::text, units, ${COUNTS_SQL} FROM platform.tenant_usage($1, $2, $3)`;
const OVERVIEW_SQL = `SELECT tenant_id::text, name, status, unit_days::float8 AS unit_days, ${COUNTS_SQL}, updated_at
  FROM platform.usage_overview($1, $2)`;

function daysOf(query: unknown): number {
  const r = Days.safeParse(query);
  if (!r.success) throw new BadRequestException('days: 1–400');
  return r.data.days;
}
function dbError(err: unknown): unknown {
  const code = (err as { code?: unknown }).code;
  if (code === '42501') return new ForbiddenException();
  if (code === 'P0002') return new NotFoundException('харилцагч олдсонгүй');
  return err;
}

@Controller('admin/v1')
export class AdminUsageController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

  /** Бүх байгууллага, мессежээр эрэмбэлсэн. `updated_at` — сүүлд өөрчлөгдсөн цаг, `null` бол хэрэглээ алга. */
  @Get('usage')
  @RequireStaff('tenants.view')
  @Header('Cache-Control', 'no-store')
  async overview(@CurrentStaff() staff: StaffPrincipal, @Query() query: unknown): Promise<{ items: AdminUsageTenant[]; updated_at: string | null }> {
    const days = daysOf(query);
    try {
      const rows = await this.db.query<AdminUsageTenant & { updated_at: Date | null }>(OVERVIEW_SQL, [staff.staffId, days]);
      let last = 0;
      const items = rows.map((r) => {
        const { updated_at, ...rest } = r;
        last = Math.max(last, updated_at?.getTime() ?? 0);
        return rest;
      });
      return { items, updated_at: last > 0 ? new Date(last).toISOString() : null };
    } catch (err) {
      throw dbError(err);
    }
  }

  @Get('tenants/:id/usage')
  @RequireStaff('tenants.view')
  @Header('Cache-Control', 'no-store')
  async tenant(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Query() query: unknown): Promise<{ days: AdminUsageDay[] }> {
    if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
    const days = daysOf(query);
    try {
      return { days: await this.db.query<AdminUsageDay>(DAYS_SQL, [staff.staffId, id, days]) };
    } catch (err) {
      throw dbError(err);
    }
  }
}
