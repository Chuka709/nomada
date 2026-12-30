// M08 «Загварын сан»: нийтийн лавлах (app.device_models, бүх tenant-д ижил, апп зөвхөн уншина).
// Нэвтэрсэн хэн ч уншина — нууц мэдээлэлгүй; төхөөрөмж суурилуулах, CSV бэлтгэхэд хэрэгтэй.
import { BadRequestException, Controller, Get, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { DatabaseService } from '../db/database.service';
import { type DeviceSetupView, readDeviceSetup } from './device-setup';

export interface DeviceModelView {
  id: string;
  vendor: string;
  name: string;
  protocol: string;
  port: number;
  param_names: Record<string, string>;
  commands: Record<string, string>;
  sensor_presets: unknown[];
  config_profile: Record<string, unknown>;
  status: 'active' | 'deprecated';
}

const ListQuery = z.strictObject({
  protocol: z
    .string()
    .regex(/^[a-z0-9_]{1,32}$/)
    .optional(),
  include_deprecated: z.enum(['true', 'false']).default('false'),
});

const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;

// SQL-ийг бүтнээр нь тогтмол болгож бичнэ (lint: string залгахгүй).
const LIST_SQL = `SELECT id, vendor, name, protocol, port, param_names, commands, sensor_presets, config_profile, status
    FROM app.device_models
   WHERE ($1::text IS NULL OR protocol = $1) AND ($2 OR status = 'active')
   ORDER BY vendor, name, id`;
const GET_SQL = `SELECT id, vendor, name, protocol, port, param_names, commands, sensor_presets, config_profile, status
    FROM app.device_models WHERE id = $1`;

@Controller('v1/device-models')
export class DeviceModelsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** OpenAPI `listDeviceModels`. */
  @SupportView()
  @Get()
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: DeviceModelView[] }> {
    const parsed = ListQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const { protocol, include_deprecated: all } = parsed.data;
    const data = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<DeviceModelView>(LIST_SQL, [protocol ?? null, all === 'true']),
    );
    return { data };
  }

  /** OpenAPI `getDeviceModel`. */
  @SupportView()
  @Get(':model_id')
  async get(@CurrentPrincipal() p: Principal, @Param('model_id') id: string): Promise<DeviceModelView> {
    if (id.length > 64 || !ID.test(id)) throw new BadRequestException('model_id: буруу хэлбэр');
    const [row] = await this.db.withTenant(p.tenantId, (tx) => tx.query<DeviceModelView>(GET_SQL, [id]));
    if (!row) throw new NotFoundException();
    return row;
  }

  /** OpenAPI `getDeviceSetup`: төхөөрөмжийг манай сервер рүү чиглүүлэх командууд. */
  @SupportView()
  @Get(':model_id/setup')
  async setup(@CurrentPrincipal() p: Principal, @Param('model_id') id: string): Promise<DeviceSetupView> {
    if (id.length > 64 || !ID.test(id)) throw new BadRequestException('model_id: буруу хэлбэр');
    const view = await this.db.withTenant(p.tenantId, (tx) => readDeviceSetup(tx, id, this.env));
    if (!view) throw new NotFoundException();
    return view;
  }
}
