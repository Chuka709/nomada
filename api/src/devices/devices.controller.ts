// M08 «Бүртгэл», «Төхөөрөмж солих»: машинд суурилуулсан төхөөрөмж. Бичлэг устгахгүй — салгахад `removed_at`
// (суурилуулалтын түүх хадгалагдана). Gateway-ийн бүртгэл (device.registry) сангийн trigger-ээр outbox → Kafka
// (20261216000100), энд нэмэлт ажилгүй. `units.configure` эрх; машин нь ACL-ээр (app.visible_unit_ids) —
// харах эрхгүй, өөр tenant-ийн, устгасан машин 404.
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
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { loadModels, MODEL_ID, modelProblem } from './models';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Gateway-ийн протоколууд (`gateway/.../protocol/*Spec`). Шинэ протокол нэмэхэд энд нэмнэ. */
export const PROTOCOLS = ['teltonika', 'gt06', 'h02', 'gps103', 'meitrack', 'ruptela', 'wialon', 'fifotrack'] as const;

/** Сангийн CHECK-тэй ижил (20261213000200, 20261217000100). Импорт ч ашиглана. */
export const DEVICE_RE = {
  identifier: /^[0-9A-Za-z_-]{4,32}$/,
  phone: /^\+?[0-9]{6,15}$/,
  iccid: /^89[0-9]{16,20}F?$/,
};
const model = z.string().trim().min(1).max(100);
const simPhone = z.string().regex(DEVICE_RE.phone);
// Хэвлэсэн ICCID-д зай, жижиг f байж болно.
const simIccid = z
  .string()
  .transform((v) => v.replace(/\s/g, '').toUpperCase())
  .pipe(z.string().regex(DEVICE_RE.iccid));
const simOperator = z.string().trim().min(1).max(50);

const modelId = z.string().max(64).regex(MODEL_ID);

const CreateBody = z.strictObject({
  // Ихэвчлэн 15 оронтой IMEI.
  device_identifier: z.string().regex(DEVICE_RE.identifier),
  // model_id өгвөл протоколыг загвараас авна (өгсөн бол таарах ёстой).
  protocol: z.enum(PROTOCOLS).optional(),
  model_id: modelId.optional(),
  model: model.optional(),
  sim_phone: simPhone.optional(),
  sim_iccid: simIccid.optional(),
  sim_operator: simOperator.optional(),
  // true: машины одоогийн төхөөрөмжийг нэг transaction-д салгаад шинийг суурилуулна (төхөөрөмж солих).
  replace: z.boolean().default(false),
});

export interface DeviceView {
  id: string;
  unit_id: string;
  device_identifier: string;
  protocol: string;
  model: string | null;
  sim_phone: string | null;
  sim_iccid: string | null;
  sim_operator: string | null;
  model_id: string | null;
  installed_at: string;
  removed_at: string | null;
}

/** PATCH: зөвхөн өгсөн талбар өөрчлөгдөнө; null — арилгана. Танигч, протокол солих бол шинээр суурилуулна. */
const PatchBody = z
  .strictObject({
    model: model.nullable().optional(),
    sim_phone: simPhone.nullable().optional(),
    sim_iccid: simIccid.nullable().optional(),
    sim_operator: simOperator.nullable().optional(),
    model_id: modelId.nullable().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, { error: 'өөрчлөх талбар алга' });

// SQL-ийг бүтнээр нь тогтмол болгож бичнэ (lint: string залгахгүй).
const LIST_SQL = `SELECT id::text, unit_id::text, device_identifier, protocol, model, sim_phone, sim_iccid, sim_operator,
         model_id, installed_at, removed_at
    FROM devices WHERE tenant_id = $1 AND unit_id = $2::uuid
   ORDER BY removed_at DESC NULLS FIRST, installed_at DESC, id
   LIMIT 1000`;
const INSERT_SQL = `INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, model, sim_phone, sim_iccid,
    sim_operator, model_id)
  VALUES ($1, $2::uuid, $3, $4, $5, $6, $7, $8, $9)
  RETURNING id::text, unit_id::text, device_identifier, protocol, model, sim_phone, sim_iccid, sim_operator,
    model_id, installed_at, removed_at`;
// $3..$6: утга; $7..$10: тухайн талбарыг өгсөн эсэх (өгөөгүйг хэвээр үлдээнэ).
const PATCH_SQL = `UPDATE devices SET
    model = CASE WHEN $7 THEN $3 ELSE model END,
    sim_phone = CASE WHEN $8 THEN $4 ELSE sim_phone END,
    sim_iccid = CASE WHEN $9 THEN $5 ELSE sim_iccid END,
    sim_operator = CASE WHEN $10 THEN $6 ELSE sim_operator END,
    model_id = CASE WHEN $12 THEN $13 ELSE model_id END,
    updated_at = now()
  WHERE tenant_id = $1 AND id = $2::uuid AND unit_id = $11::uuid AND removed_at IS NULL
  RETURNING id::text, unit_id::text, device_identifier, protocol, model, sim_phone, sim_iccid, sim_operator,
    model_id, installed_at, removed_at`;
interface Row {
  id: string;
  unit_id: string;
  device_identifier: string;
  protocol: string;
  model: string | null;
  sim_phone: string | null;
  sim_iccid: string | null;
  sim_operator: string | null;
  model_id: string | null;
  installed_at: Date;
  removed_at: Date | null;
}
const view = (r: Row): DeviceView => ({
  ...r,
  installed_at: r.installed_at.toISOString(),
  removed_at: r.removed_at?.toISOString() ?? null,
});

/** pg-ийн unique violation (23505). */
const isUniqueViolation = (err: unknown): err is { constraint?: string } =>
  typeof err === 'object' && err !== null && (err as { code?: unknown }).code === '23505';

/** Unique constraint → хэрэглэгчийн мессеж. RLS-тэй хүснэгтэд DETAIL нуугдах ч constraint-ийн нэр ирнэ. */
function conflictMessage(constraint: string | undefined): string {
  if (constraint === 'devices_unit_active_key') return 'машинд идэвхтэй төхөөрөмж байна — replace=true-ээр солино';
  if (constraint === 'devices_sim_iccid_active_key') return 'энэ SIM (ICCID) өөр төхөөрөмжид бүртгэлтэй байна';
  return 'энэ танигчтай төхөөрөмж өөр машинд суурилуулсан байна';
}

function unitIdOf(param: string): string {
  const id = param.toLowerCase();
  if (!UUID.test(id)) throw new BadRequestException('unit_id: UUID биш');
  return id;
}

@Controller('v1/units/:unit_id/devices')
export class DevicesController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
  }

  /** Машиныг ACL-ээр шалгаж, мөрийг түгжинэ (registry trigger-ийн дараалал, зэрэг солих). */
  private static async lockVisibleUnit(tx: TenantTx, p: Principal, unitId: string): Promise<void> {
    const rows = await tx.query(
      `SELECT 1 FROM units u
        WHERE u.tenant_id = $1 AND u.id = $3::uuid
          AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($2))
        FOR NO KEY UPDATE`,
      [p.tenantId, p.userId, unitId],
    );
    if (rows.length === 0) throw new NotFoundException();
  }

  /** OpenAPI `listUnitDevices`: суурилуулалтын түүх, шинээс хуучин руу (идэвхтэй нь эхэнд). */
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Param('unit_id') unitParam: string): Promise<{ data: DeviceView[] }> {
    DevicesController.allow(p);
    const unitId = unitIdOf(unitParam);
    const rows = await this.db.withTenant(p.tenantId, async (tx) => {
      const visible = await tx.query(`SELECT 1 FROM app.visible_unit_ids($1) v WHERE v.unit_id = $2::uuid`, [
        p.userId,
        unitId,
      ]);
      if (visible.length === 0) throw new NotFoundException();
      return tx.query<Row>(LIST_SQL, [p.tenantId, unitId]);
    });
    return { data: rows.map(view) };
  }

  /** OpenAPI `installUnitDevice`. Машинд идэвхтэй төхөөрөмж байвал `replace` шаардана (эс бөгөөс 409). */
  @Post()
  @HttpCode(201)
  async install(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Body() body: unknown,
  ): Promise<DeviceView> {
    DevicesController.allow(p);
    const unitId = unitIdOf(unitParam);
    const parsed = CreateBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const b = parsed.data;
    if (b.protocol === undefined && b.model_id === undefined) throw new BadRequestException('protocol эсвэл model_id');
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await DevicesController.lockVisibleUnit(tx, p, unitId);
        let protocol: string | undefined = b.protocol;
        let modelName = b.model;
        if (b.model_id !== undefined) {
          const m = (await loadModels(tx, [b.model_id])).get(b.model_id);
          const problem = modelProblem(m, b.protocol);
          if (problem !== null || m === undefined) throw new BadRequestException(`model_id: ${problem ?? ''}`);
          protocol = m.protocol;
          modelName ??= m.name;
        }
        if (b.replace) {
          await tx.query(
            `UPDATE devices SET removed_at = now(), updated_at = now()
              WHERE tenant_id = $1 AND unit_id = $2::uuid AND removed_at IS NULL`,
            [p.tenantId, unitId],
          );
        }
        const [row] = await tx.query<Row>(
          INSERT_SQL,
          [
            p.tenantId,
            unitId,
            b.device_identifier,
            protocol,
            modelName ?? null,
            b.sim_phone ?? null,
            b.sim_iccid ?? null,
            b.sim_operator ?? null,
            b.model_id ?? null,
          ],
        );
        if (!row) throw new Error('INSERT RETURNING хоосон');
        return view(row);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        // Аль tenant, аль машин гэдгийг задруулахгүй (танигч бүх tenant даяар давтагдашгүй).
        throw new ConflictException(conflictMessage(err.constraint));
      }
      throw err;
    }
  }

  /** OpenAPI `updateUnitDevice`: идэвхтэй төхөөрөмжийн загвар, SIM. Салгасан → 404. */
  @Patch(':device_id')
  async update(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Param('device_id') deviceParam: string,
    @Body() body: unknown,
  ): Promise<DeviceView> {
    DevicesController.allow(p);
    const unitId = unitIdOf(unitParam);
    const deviceId = deviceParam.toLowerCase();
    if (!UUID.test(deviceId)) throw new BadRequestException('device_id: UUID биш');
    const parsed = PatchBody.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.') || i.message).join(', '));
    }
    const b = parsed.data;
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await DevicesController.lockVisibleUnit(tx, p, unitId);
        if (b.model_id) {
          // Загвар солиход протокол таарах ёстой (протокол солих бол шинээр суурилуулна).
          const [dev] = await tx.query<{ protocol: string }>(
            `SELECT protocol FROM devices
              WHERE tenant_id = $1 AND id = $2::uuid AND unit_id = $3::uuid AND removed_at IS NULL`,
            [p.tenantId, deviceId, unitId],
          );
          if (!dev) throw new NotFoundException();
          const problem = modelProblem((await loadModels(tx, [b.model_id])).get(b.model_id), dev.protocol);
          if (problem !== null) throw new BadRequestException(`model_id: ${problem}`);
        }
        const [row] = await tx.query<Row>(PATCH_SQL, [
          p.tenantId,
          deviceId,
          b.model ?? null,
          b.sim_phone ?? null,
          b.sim_iccid ?? null,
          b.sim_operator ?? null,
          b.model !== undefined,
          b.sim_phone !== undefined,
          b.sim_iccid !== undefined,
          b.sim_operator !== undefined,
          unitId,
          b.model_id !== undefined,
          b.model_id ?? null,
        ]);
        if (!row) throw new NotFoundException();
        return view(row);
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw new ConflictException(conflictMessage(err.constraint));
      throw err;
    }
  }

  /** OpenAPI `removeUnitDevice`: салгана (`removed_at`), түүх хадгалагдана. Аль хэдийн салгасан → 404. */
  @Delete(':device_id')
  @HttpCode(204)
  async remove(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Param('device_id') deviceParam: string,
  ): Promise<void> {
    DevicesController.allow(p);
    const unitId = unitIdOf(unitParam);
    const deviceId = deviceParam.toLowerCase();
    if (!UUID.test(deviceId)) throw new BadRequestException('device_id: UUID биш');
    await this.db.withTenant(p.tenantId, async (tx) => {
      await DevicesController.lockVisibleUnit(tx, p, unitId);
      const rows = await tx.query(
        `UPDATE devices SET removed_at = now(), updated_at = now()
          WHERE tenant_id = $1 AND unit_id = $2::uuid AND id = $3::uuid AND removed_at IS NULL
          RETURNING 1`,
        [p.tenantId, unitId, deviceId],
      );
      if (rows.length === 0) throw new NotFoundException();
    });
  }
}
