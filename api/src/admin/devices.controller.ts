import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import { PlatformDbService } from '../db/platform-db.service';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';

// Бүх байгууллагаас төхөөрөмж хайх, загварын сан (M09, ADR-0045). Хайлт бүрийг сангийн функц өөрөө аудитад бичнэ.

export interface AdminDevice {
  id: string;
  tenant_id: string;
  tenant_name: string;
  tenant_status: string;
  unit_id: string;
  unit_name: string;
  plate_number: string | null;
  unit_status: string;
  device_identifier: string;
  protocol: string;
  model: string | null;
  sim_phone: string | null;
  sim_iccid: string | null;
  sim_operator: string | null;
  installed_at: Date;
  /** Одоо ашиглаж байгаа бол `null`. */
  removed_at: Date | null;
}

export interface AdminDeviceModel {
  id: string;
  vendor: string;
  name: string;
  protocol: string;
  port: number;
  status: 'active' | 'deprecated';
  param_names: Record<string, string>;
  commands: Record<string, string>;
  sensor_presets: unknown[];
  /** Командын загвар: `{host}`, `{port}` г.м. орлуулгыг нөхөөгүй. */
  config_profile: Record<string, unknown>;
  /** Бүх байгууллагад одоо ашиглаж байгаа төхөөрөмж. */
  devices: number;
}

const MAX_ROWS = 50;
// Дугаар нь URL-аар явахгүй (серверийн лог, хөтчийн түүхэд үлдэнэ), тиймээс POST.
const SearchBody = z.strictObject({ query: z.string({ error: 'query: хайх дугаар' }).max(64, { error: 'query: 64 тэмдэгтээс ихгүй' }) });

const FIND_SQL = `SELECT id::text, tenant_id::text, tenant_name, tenant_status, unit_id::text, unit_name, plate_number, unit_status,
       device_identifier, protocol, model, sim_phone, sim_iccid, sim_operator, installed_at, removed_at
  FROM platform.find_devices($1, $2)`;
const MODELS_SQL = `SELECT id, vendor, name, protocol, port, status, param_names, commands, sensor_presets, config_profile, devices
  FROM platform.device_models($1)`;

@Controller('admin/v1')
export class AdminDevicesController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

  @Post('devices/search')
  @HttpCode(200)
  @RequireStaff('devices.search')
  @Header('Cache-Control', 'no-store')
  async search(@CurrentStaff() staff: StaffPrincipal, @Body() body: unknown): Promise<{ items: AdminDevice[]; truncated: boolean }> {
    const r = SearchBody.safeParse(body);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
    const rows = await this.#query<AdminDevice>(FIND_SQL, [staff.staffId, r.data.query]);
    return { items: rows.slice(0, MAX_ROWS), truncated: rows.length > MAX_ROWS };
  }

  @Get('device-models')
  @RequireStaff('device_models.view')
  @Header('Cache-Control', 'no-store')
  async models(@CurrentStaff() staff: StaffPrincipal): Promise<{ items: AdminDeviceModel[] }> {
    return { items: await this.#query<AdminDeviceModel>(MODELS_SQL, [staff.staffId]) };
  }

  async #query<T extends object>(sql: string, values: unknown[]): Promise<T[]> {
    try {
      return await this.db.query<T>(sql, values);
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === '42501') throw new ForbiddenException();
      if (code === '22023') throw new BadRequestException('Дугаарын сүүлийн 4-өөс дээш оронг бичнэ үү');
      throw err;
    }
  }
}
