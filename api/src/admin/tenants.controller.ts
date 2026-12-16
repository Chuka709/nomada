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
} from '@nestjs/common';
import { z } from 'zod';
import { PlatformDbService } from '../db/platform-db.service';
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
    case '23505':
      return new ConflictException();
    default:
      return err;
  }
}

@Controller('admin/v1/tenants')
export class TenantsController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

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

  @Post()
  @HttpCode(201)
  @RequireStaff('tenants.create')
  async create(@CurrentStaff() staff: StaffPrincipal, @Body() body: unknown): Promise<{ id: string }> {
    const parsed = CreateBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(issues(parsed.error));
    const b = parsed.data;
    try {
      const [row] = await this.db.query<{ id: string }>(
        'SELECT platform.create_tenant($1, $2, $3, $4, $5)::text AS id',
        [staff.staffId, b.name, b.unit_limit, b.timezone ?? null, b.reason],
      );
      if (!row) throw new Error('create_tenant хоосон');
      return { id: row.id };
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
