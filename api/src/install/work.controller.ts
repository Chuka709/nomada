import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { z } from 'zod';
import { NO_TENANT } from '../auth/auth.guard';
import { CurrentInstaller, ForInstaller, type Installer } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { type ImageType, sniffImage } from '../common/image';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { conflictMessage, DEVICE_RE, installDevice, isUniqueViolation } from '../devices/install-device';
import { type DeviceSetupView, readDeviceSetup } from '../devices/device-setup';
import { MODEL_ID } from '../devices/models';
import { parse, pathId } from '../drivers/shared';
import { unavailable } from '../storage/http';
import { ObjectStorage } from '../storage/object-storage';
import { type Checks, readChecks } from './checks';
import { installationPhotoKey, PHOTO_KINDS, type PhotoKind, sendPhoto } from './photos';

// OpenAPI `getInstallerUnit` … `finishInstallerJob` (ADR-0023 §3–5): нэг ажлын машинууд дээрх ажил.
// Хүсэлт бүр ажлыг шинээр шалгана: цуцалсан, дууссан, хугацаа нь өнгөрсөн, салсан ажил — 404.
// Гадны дуудлага (ClickHouse, объект сан) transaction-ы гадна.

export const MAX_PHOTOS = 10;
const UNIT_TYPES = ['car', 'truck', 'bus', 'special', 'trailer', 'motorcycle', 'other'] as const;

const JOBS_SQL = 'SELECT tenant_id::text AS tenant FROM app.installer_jobs($1::uuid) WHERE job_id = $2::uuid';
const JOB_SQL = `SELECT id::text AS id, new_unit_limit, new_unit_group_id::text AS group_id FROM installation_jobs
   WHERE tenant_id = $1 AND id = $2::uuid AND installer_id = $3::uuid AND status = 'open' AND expires_at > now()`;
const JOB_LOCK_SQL = `${JOB_SQL} FOR UPDATE`;
// Идэвхтэй төхөөрөмж ба түүнийг энэ ажлаар холбосон эсэх. SIM-ийг зөвхөн өөрийн холбосноос харуулна.
const UNIT_SQL = `SELECT u.id::text AS id, u.name, u.plate_number, u.type, u.status = 'active' AS active,
         u.ignition_sensor = 'connected' AS wired, ju.note, ju.finished_at,
         d.id::text AS device_id, d.device_identifier, d.model, d.model_id, d.protocol, d.installed_at,
         w.device_id IS NOT NULL AS mine,
         CASE WHEN w.device_id IS NOT NULL THEN d.sim_phone END AS sim_phone,
         CASE WHEN w.device_id IS NOT NULL THEN d.sim_iccid END AS sim_iccid,
         r.device_identifier AS replaced_identifier, r.model AS replaced_model
    FROM installation_job_units ju
    JOIN units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id AND u.status <> 'deleted'
    LEFT JOIN devices d ON d.tenant_id = u.tenant_id AND d.unit_id = u.id AND d.removed_at IS NULL
    LEFT JOIN installation_devices w ON w.tenant_id = ju.tenant_id AND w.job_id = ju.job_id AND w.unit_id = ju.unit_id AND w.device_id = d.id
    LEFT JOIN devices r ON r.tenant_id = w.tenant_id AND r.id = w.replaced_id
   WHERE ju.tenant_id = $1 AND ju.job_id = $2::uuid AND ju.unit_id = $3::uuid`;
const UNIT_LOCK_SQL = `SELECT 1 FROM units WHERE tenant_id = $1 AND id = $2::uuid AND status <> 'deleted' FOR NO KEY UPDATE`;
const PHOTOS_SQL = `SELECT id::text AS id, kind, created_at FROM installation_photos
   WHERE tenant_id = $1 AND job_id = $2::uuid AND unit_id = $3::uuid ORDER BY created_at, id`;
const MODELS_SQL = `SELECT id, vendor, name FROM app.device_models WHERE status = 'active' ORDER BY vendor, name, id`;
const EVENT_SQL = `INSERT INTO installation_events (tenant_id, job_id, unit_id, kind, installer_login, detail)
  VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6::jsonb)`;
// Аль нэг өөрчлөлт хийвэл машины өмнөх дүн хүчингүй.
const REOPEN_SQL = `UPDATE installation_job_units SET finished_at = NULL, checks = NULL
   WHERE tenant_id = $1 AND job_id = $2::uuid AND unit_id = $3::uuid AND finished_at IS NOT NULL`;
const SAME_JOB_SQL = `SELECT u.name FROM devices d
    JOIN installation_devices w ON w.tenant_id = d.tenant_id AND w.device_id = d.id AND w.job_id = $2::uuid
    JOIN units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id
   WHERE d.tenant_id = $1 AND d.device_identifier = $3 AND d.removed_at IS NULL AND d.unit_id <> $4::uuid`;
const BIND_SQL = `INSERT INTO installation_devices (tenant_id, job_id, unit_id, device_id, replaced_id, installed_at)
  VALUES ($1, $2::uuid, $3::uuid, $4::uuid, $5::uuid, $6)`;
const DETACH_SQL = `UPDATE devices SET removed_at = now(), updated_at = now()
   WHERE tenant_id = $1 AND id = $2::uuid AND removed_at IS NULL RETURNING 1`;
const IGNITION_SQL = `UPDATE units SET ignition_sensor = $3 WHERE tenant_id = $1 AND id = $2::uuid AND ignition_sensor <> $3 RETURNING 1`;
const ADDED_SQL = 'SELECT count(*)::int AS n FROM installation_job_units WHERE tenant_id = $1 AND job_id = $2::uuid AND added';
const PLATE_SQL = `SELECT 1 FROM units WHERE tenant_id = $1 AND status <> 'deleted'
   AND upper(regexp_replace(plate_number, '[\\s-]', '', 'g')) = upper(regexp_replace($2, '[\\s-]', '', 'g')) LIMIT 1`;
const ADD_UNIT_SQL = `INSERT INTO units (tenant_id, name, plate_number, type) VALUES ($1, $2, $2, $3) RETURNING id::text AS id`;
const ADD_JOB_UNIT_SQL = 'INSERT INTO installation_job_units (tenant_id, job_id, unit_id, added) VALUES ($1, $2::uuid, $3::uuid, true)';
// Бүлгийг түгжиж уншина: зэрэг устгавал гишүүнчлэл алдаа өгөхгүй, зүгээр л орохгүй.
const ADD_GROUP_SQL = `INSERT INTO unit_group_members (tenant_id, unit_id, group_id)
  SELECT tenant_id, $2::uuid, id FROM unit_groups WHERE tenant_id = $1 AND id = $3::uuid FOR KEY SHARE`;
const PHOTO_SQL = `SELECT job_id = $2::uuid AND unit_id = $3::uuid AS here, content_type FROM installation_photos
   WHERE tenant_id = $1 AND id = $4::uuid`;
const ADD_PHOTO_SQL = `INSERT INTO installation_photos (id, tenant_id, job_id, unit_id, kind, content_type, size_bytes)
  VALUES ($4::uuid, $1, $2::uuid, $3::uuid, $5, $6, $7) ON CONFLICT (id) DO NOTHING RETURNING 1`;
const DROP_PHOTO_SQL = `DELETE FROM installation_photos WHERE tenant_id = $1 AND job_id = $2::uuid AND unit_id = $3::uuid AND id = $4::uuid RETURNING 1`;
const FINISH_UNIT_SQL = `UPDATE installation_job_units SET finished_at = now(), checks = $4::jsonb, note = $5
   WHERE tenant_id = $1 AND job_id = $2::uuid AND unit_id = $3::uuid`;
const LEFT_SQL = `SELECT count(*)::int AS n FROM installation_job_units ju
    JOIN units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id AND u.status <> 'deleted'
   WHERE ju.tenant_id = $1 AND ju.job_id = $2::uuid AND ju.finished_at IS NULL`;
const FINISH_JOB_SQL = `UPDATE installation_jobs SET status = 'done', closed_at = now(), result_note = $3 WHERE tenant_id = $1 AND id = $2::uuid`;
const REVOKE_SQL = `UPDATE installation_invites SET revoked_at = now() WHERE tenant_id = $1 AND job_id = $2::uuid AND revoked_at IS NULL`;

const note = z.string().trim().max(1000, { error: 'note: 1000 тэмдэгтээс ихгүй' }).nullish();
const DeviceBody = z.strictObject({
  device_identifier: z.string().trim().regex(DEVICE_RE.identifier, { error: 'Төхөөрөмжийн дугаар 4–32 үсэг, тоо байна' }),
  model_id: z.string().max(64).regex(MODEL_ID, { error: 'model_id: буруу хэлбэр' }),
  sim_phone: z
    .string()
    .transform((v) => v.replace(/[\s-]/g, ''))
    .pipe(z.string().regex(DEVICE_RE.phone, { error: 'SIM-ийн дугаар буруу' }))
    .optional(),
  sim_iccid: z
    .string()
    .transform((v) => v.replace(/\s/g, '').toUpperCase())
    .pipe(z.string().regex(DEVICE_RE.iccid, { error: 'SIM картын ICCID буруу' }))
    .optional(),
  /** Суурилуулагчид харуулсан, салгахыг нь баталсан төхөөрөмж. */
  replaces: z.uuid().optional(),
});
const UnitBody = z.strictObject({
  plate_number: z.string().trim().min(1, { error: 'Улсын дугаар оруулна уу' }).max(20, { error: 'Улсын дугаар 20 тэмдэгтээс ихгүй' }),
  type: z.enum(UNIT_TYPES).default('car'),
});
const IgnitionBody = z.strictObject({ wired: z.boolean() });
const FinishBody = z.strictObject({ note });
const PhotoQuery = z.object({ kind: z.enum(PHOTO_KINDS) });

interface UnitRow {
  id: string;
  name: string;
  plate_number: string | null;
  type: string;
  active: boolean;
  wired: boolean;
  note: string | null;
  finished_at: Date | null;
  device_id: string | null;
  device_identifier: string;
  model: string | null;
  model_id: string | null;
  protocol: string;
  installed_at: Date;
  mine: boolean;
  sim_phone: string | null;
  sim_iccid: string | null;
  replaced_identifier: string | null;
  replaced_model: string | null;
}
export interface InstallerUnitView {
  id: string;
  name: string;
  plate_number: string | null;
  type: string;
  /** `false` — менежер түр зогсоосон: өгөгдөл хүлээж авахгүй. */
  active: boolean;
  device: {
    id: string;
    identifier: string;
    model: string | null;
    /** Загварын санд байгаа бол тохируулах заавартай. */
    model_id: string | null;
    installed_at: string;
    /** Энэ ажлаар холбосон. */
    mine: boolean;
    sim_phone: string | null;
    sim_iccid: string | null;
    replaced: { identifier: string; model: string | null } | null;
  } | null;
  /** Энэ ажлаар төхөөрөмж холбоогүй бол `null`. */
  checks: Checks | null;
  photos: { id: string; kind: PhotoKind; created_at: string }[];
  note: string | null;
  finished_at: string | null;
}
interface Job {
  id: string;
  new_unit_limit: number;
  group_id: string | null;
}
interface PhotoRow {
  id: string;
  kind: PhotoKind;
  created_at: Date;
}

const conflict = (code: string, message: string): ConflictException =>
  new ConflictException({ statusCode: 409, error: 'Conflict', code, message });

@Controller('v1/install')
@ForInstaller()
export class InstallWorkController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly clickhouse: ClickHouseClient,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
    @Inject(ENV) private readonly env: Env,
  ) {}

  @Get('models')
  async models(): Promise<{ data: { id: string; vendor: string; name: string }[] }> {
    return {
      data: await this.db.withTenant(NO_TENANT, (tx) => tx.query<{ id: string; vendor: string; name: string }>(MODELS_SQL)),
    };
  }

  /** OpenAPI `getInstallerModelSetup`: ажилтны `getDeviceSetup`-тай ижил. */
  @Get('models/:model_id/setup')
  async setup(@Param('model_id') id: string): Promise<DeviceSetupView> {
    if (id.length > 64 || !MODEL_ID.test(id)) throw new BadRequestException('model_id: буруу хэлбэр');
    const view = await this.db.withTenant(NO_TENANT, (tx) => readDeviceSetup(tx, id, this.env));
    if (!view) throw new NotFoundException();
    return view;
  }

  /** Менежерийн зөвшөөрсөн тоонд багтаан шинэ машин бүртгэнэ. */
  @Post('jobs/:job_id/units')
  @HttpCode(201)
  async addUnit(@CurrentInstaller() me: Installer, @Param('job_id') rawJob: string, @Body() body: unknown): Promise<{ id: string }> {
    const jobId = pathId(rawJob);
    const b = parse(UnitBody, body);
    const tenant = await this.#tenant(me, jobId);
    try {
      return await this.db.withTenant(tenant, async (tx) => {
        const job = await lockJob(tx, tenant, jobId, me);
        const [added] = await tx.query<{ n: number }>(ADDED_SQL, [tenant, jobId]);
        if ((added?.n ?? 0) >= job.new_unit_limit) {
          throw conflict('new_unit_limit', 'Шинэ машин нэмэх тоо дууссан. Ажил өгсөн хүндээ хэлнэ үү');
        }
        if ((await tx.query(PLATE_SQL, [tenant, b.plate_number])).length > 0) {
          throw conflict('plate_exists', 'Ийм дугаартай машин бүртгэлтэй байна. Ажил өгсөн хүнээрээ ажилд нэмүүлнэ үү');
        }
        const [u] = await tx.query<{ id: string }>(ADD_UNIT_SQL, [tenant, b.plate_number, b.type]);
        if (!u) throw new Error('units INSERT мөр буцаасангүй');
        if (job.group_id) await tx.query(ADD_GROUP_SQL, [tenant, u.id, job.group_id]);
        await tx.query(ADD_JOB_UNIT_SQL, [tenant, jobId, u.id]);
        await log(tx, tenant, jobId, u.id, 'unit_added', me, { plate_number: b.plate_number });
        return u;
      });
    } catch (err) {
      const e = err as { code?: unknown; constraint?: unknown };
      if (e.code === '23514' && e.constraint === 'units_tenant_unit_limit') {
        throw conflict('unit_limit', 'Байгууллагын машины хязгаарт хүрсэн. Ажил өгсөн хүндээ хэлнэ үү');
      }
      throw err;
    }
  }

  @Get('jobs/:job_id/units/:unit_id')
  @Header('Cache-Control', 'no-store')
  async unit(
    @CurrentInstaller() me: Installer,
    @Param('job_id') rawJob: string,
    @Param('unit_id') rawUnit: string,
  ): Promise<InstallerUnitView> {
    const at = await this.#at(me, rawJob, rawUnit);
    return this.#view(me, at);
  }

  /** Төхөөрөмж холбох. Машинд өөр төхөөрөмж байвал `replaces`-ээр яг түүнийг нэрлэнэ. */
  @Post('jobs/:job_id/units/:unit_id/device')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async install(
    @CurrentInstaller() me: Installer,
    @Param('job_id') rawJob: string,
    @Param('unit_id') rawUnit: string,
    @Body() body: unknown,
  ): Promise<InstallerUnitView> {
    const b = parse(DeviceBody, body);
    const at = await this.#at(me, rawJob, rawUnit);
    try {
      await this.#change(me, at, async (tx, u) => {
        if (!u.active) throw conflict('unit_inactive', 'Энэ машиныг түр зогсоосон байна. Ажил өгсөн хүндээ хэлнэ үү');
        if (u.device_id !== (b.replaces?.toLowerCase() ?? null)) {
          // Хариу нь замдаа алдагдсан хүсэлтийг давтсан: аль хэдийн холбогдсон.
          if (u.mine && u.device_identifier === b.device_identifier) return false;
          throw conflict('device_changed', 'Машин дээрх төхөөрөмжийн бүртгэл өөрчлөгдсөн байна. Дахин шалгана уу');
        }
        const [same] = await tx.query<{ name: string }>(SAME_JOB_SQL, [at.tenant, at.job, b.device_identifier, at.unit]);
        if (same) throw conflict('device_in_job', `Энэ төхөөрөмжийг ${same.name} машинд холбосон байна. Эхлээд тэндээс салгана уу`);
        const { row, replaced } = await installDevice(tx, at.tenant, at.unit, { ...b, replace: u.device_id !== null });
        await tx.query(BIND_SQL, [at.tenant, at.job, at.unit, row.id, replaced, row.installed_at]);
        await log(tx, at.tenant, at.job, at.unit, 'device_installed', me, {
          identifier: row.device_identifier,
          model: row.model,
          ...(replaced ? { replaced: u.device_identifier } : {}),
        });
        return true;
      });
    } catch (err) {
      if (isUniqueViolation(err)) throw conflict('device_taken', takenMessage(err.constraint));
      throw err;
    }
    return this.#view(me, at);
  }

  /** Зөвхөн энэ ажлаар холбосон төхөөрөмж. */
  @Post('jobs/:job_id/units/:unit_id/device/remove')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async detach(
    @CurrentInstaller() me: Installer,
    @Param('job_id') rawJob: string,
    @Param('unit_id') rawUnit: string,
  ): Promise<InstallerUnitView> {
    const at = await this.#at(me, rawJob, rawUnit);
    await this.#change(me, at, async (tx, u) => {
      if (!u.device_id || !u.mine) throw conflict('not_mine', 'Зөвхөн энэ ажлаар холбосон төхөөрөмжөө салгана');
      await tx.query(DETACH_SQL, [at.tenant, u.device_id]);
      await log(tx, at.tenant, at.job, at.unit, 'device_removed', me, { identifier: u.device_identifier });
    });
    return this.#view(me, at);
  }

  /** Асаалтын утас холбосон эсэх. «Үгүй» бол тайлан, газрын зураг төхөөрөмжийн асаалтыг харуулахгүй. */
  @Post('jobs/:job_id/units/:unit_id/ignition')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async ignition(
    @CurrentInstaller() me: Installer,
    @Param('job_id') rawJob: string,
    @Param('unit_id') rawUnit: string,
    @Body() body: unknown,
  ): Promise<InstallerUnitView> {
    const { wired } = parse(IgnitionBody, body);
    const at = await this.#at(me, rawJob, rawUnit);
    await this.#change(me, at, async (tx, u) => {
      if (!u.mine) throw conflict('not_mine', 'Эхлээд төхөөрөмжөө холбоно уу');
      const changed = await tx.query(IGNITION_SQL, [at.tenant, at.unit, wired ? 'connected' : 'none']);
      if (changed.length > 0) await log(tx, at.tenant, at.job, at.unit, wired ? 'ignition_connected' : 'ignition_none', me, {});
    });
    return this.#view(me, at);
  }

  /** `photo_id` — аппын үүсгэсэн id: дахин илгээхэд давхардахгүй. */
  @Put('jobs/:job_id/units/:unit_id/photos/:photo_id')
  @HttpCode(204)
  async putPhoto(
    @CurrentInstaller() me: Installer,
    @Param('job_id') rawJob: string,
    @Param('unit_id') rawUnit: string,
    @Param('photo_id') rawPhoto: string,
    @Query() query: unknown,
    @Body() body: unknown,
  ): Promise<void> {
    const { kind } = parse(PhotoQuery, query);
    const photo = pathId(rawPhoto);
    if (!Buffer.isBuffer(body)) throw new UnsupportedMediaTypeException('image/jpeg, image/png эсвэл image/webp илгээнэ');
    const type = sniffImage(body);
    if (!type) throw new BadRequestException('Файл JPEG, PNG, WebP зураг биш');
    const at = await this.#at(me, rawJob, rawUnit);
    /** Аль хэдийн хадгалсан бол `true`. */
    const check = async (tx: TenantTx): Promise<boolean> => {
      const [p] = await tx.query<{ here: boolean }>(PHOTO_SQL, [at.tenant, at.job, at.unit, photo]);
      if (p && !p.here) throw conflict('photo_taken', 'photo_id: өөр машинд ашигласан');
      if (p) return true;
      if ((await tx.query(PHOTOS_SQL, [at.tenant, at.job, at.unit])).length >= MAX_PHOTOS) {
        throw conflict('photo_limit', `Нэг машинд ${String(MAX_PHOTOS)}-аас олон зураг болохгүй`);
      }
      return false;
    };
    const exists = await this.db.withTenant(at.tenant, async (tx) => {
      await readUnit(tx, at, me);
      return check(tx);
    });
    if (exists) return;
    const key = installationPhotoKey(at.tenant, at.job, photo);
    await this.storage.put(key, body, type).catch(unavailable);
    await this.#change(
      me,
      at,
      async (tx) => {
        if (await check(tx)) return;
        const added = await tx.query(ADD_PHOTO_SQL, [at.tenant, at.job, at.unit, photo, kind, type, body.length]);
        // Өөр байгууллагын ижил id: RLS харуулахгүй ч түлхүүр давхцана.
        if (added.length === 0) throw conflict('photo_taken', 'photo_id: ашигласан');
      },
      { reopen: false },
    );
  }

  @Get('jobs/:job_id/units/:unit_id/photos/:photo_id')
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async photo(
    @CurrentInstaller() me: Installer,
    @Param('job_id') rawJob: string,
    @Param('unit_id') rawUnit: string,
    @Param('photo_id') rawPhoto: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    const photo = pathId(rawPhoto);
    const at = await this.#at(me, rawJob, rawUnit);
    const row = await this.db.withTenant(at.tenant, async (tx) => {
      await readUnit(tx, at, me);
      const [p] = await tx.query<{ here: boolean; content_type: ImageType }>(PHOTO_SQL, [at.tenant, at.job, at.unit, photo]);
      if (!p?.here) throw new NotFoundException();
      return p;
    });
    return sendPhoto(this.storage, installationPhotoKey(at.tenant, at.job, photo), row.content_type, res);
  }

  @Post('jobs/:job_id/units/:unit_id/photos/:photo_id/remove')
  @HttpCode(204)
  async removePhoto(
    @CurrentInstaller() me: Installer,
    @Param('job_id') rawJob: string,
    @Param('unit_id') rawUnit: string,
    @Param('photo_id') rawPhoto: string,
  ): Promise<void> {
    const photo = pathId(rawPhoto);
    const at = await this.#at(me, rawJob, rawUnit);
    await this.#change(me, at, async (tx) => {
      const gone = await tx.query(DROP_PHOTO_SQL, [at.tenant, at.job, at.unit, photo]);
      if (gone.length === 0) throw new NotFoundException();
      await log(tx, at.tenant, at.job, at.unit, 'photo_removed', me, {});
    });
    await this.storage.removeQuietly([installationPhotoKey(at.tenant, at.job, photo)]);
  }

  /** Машиныг дуусгах: байрлалын зураг заавал; дутуу шалгалттай бол тайлбар заавал. Шалгалтын дүн хуулагдан үлдэнэ. */
  @Post('jobs/:job_id/units/:unit_id/finish')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async finishUnit(
    @CurrentInstaller() me: Installer,
    @Param('job_id') rawJob: string,
    @Param('unit_id') rawUnit: string,
    @Body() body: unknown,
  ): Promise<InstallerUnitView> {
    const text = parse(FinishBody, body).note || null;
    const at = await this.#at(me, rawJob, rawUnit);
    const before = await this.db.withTenant(at.tenant, (tx) => readUnit(tx, at, me));
    if (!before.device_id || !before.mine) throw conflict('no_device', 'Эхлээд төхөөрөмжөө холбоно уу');
    const checks = await this.#checks(at, before);
    if (!checks.complete && !text) throw conflict('note_required', 'Шалгалт дутуу байна. Шалтгааныг тайлбарт бичнэ үү');
    await this.#change(
      me,
      at,
      async (tx, u) => {
        // Шалгалт уншсанаас хойш өөрчлөгдсөн бол дүн өөр төхөөрөмжийнх болно.
        if (u.device_id !== before.device_id || u.wired !== before.wired) {
          throw conflict('device_changed', 'Машины бүртгэл өөрчлөгдсөн байна. Дахин шалгана уу');
        }
        const photos = await tx.query<PhotoRow>(PHOTOS_SQL, [at.tenant, at.job, at.unit]);
        if (!photos.some((p) => p.kind === 'placement')) {
          throw conflict('photo_required', 'Төхөөрөмжийн байрлалын зураг нэмнэ үү');
        }
        await tx.query(FINISH_UNIT_SQL, [at.tenant, at.job, at.unit, JSON.stringify(checks), text]);
        await log(tx, at.tenant, at.job, at.unit, 'unit_finished', me, { complete: checks.complete });
      },
      { reopen: false },
    );
    return this.#view(me, at);
  }

  /** Ажлыг дуусгах: суурилуулагчийн эрх тэр даруй хаагдана. Үлдсэн машинтай бол тайлбар заавал. */
  @Post('jobs/:job_id/finish')
  @HttpCode(204)
  async finishJob(@CurrentInstaller() me: Installer, @Param('job_id') rawJob: string, @Body() body: unknown): Promise<void> {
    const jobId = pathId(rawJob);
    const text = parse(FinishBody, body).note || null;
    const tenant = await this.#tenant(me, jobId);
    await this.db.withTenant(tenant, async (tx) => {
      await lockJob(tx, tenant, jobId, me);
      const [left] = await tx.query<{ n: number }>(LEFT_SQL, [tenant, jobId]);
      const unfinished = left?.n ?? 0;
      if (unfinished > 0 && !text) {
        throw conflict('note_required', `${String(unfinished)} машин дуусаагүй байна. Шалтгааныг тайлбарт бичнэ үү`);
      }
      await tx.query(FINISH_JOB_SQL, [tenant, jobId, text]);
      await tx.query(REVOKE_SQL, [tenant, jobId]);
      await log(tx, tenant, jobId, null, 'job_finished', me, { unfinished });
    });
  }

  async #tenant(me: Installer, job: string): Promise<string> {
    const [r] = await this.db.withTenant(NO_TENANT, (tx) => tx.query<{ tenant: string }>(JOBS_SQL, [me.id, job]));
    if (!r) throw new NotFoundException();
    return r.tenant;
  }

  async #at(me: Installer, rawJob: string, rawUnit: string): Promise<At> {
    const job = pathId(rawJob);
    const unit = pathId(rawUnit);
    return { tenant: await this.#tenant(me, job), job, unit };
  }

  /** Ажил, машиныг түгжээд өөрчилнө. `reopen` — дууссан машиныг дахин нээнэ (`work` нь `false` буцаавал үгүй). */
  async #change(
    me: Installer,
    at: At,
    work: (tx: TenantTx, u: UnitRow) => Promise<unknown>,
    { reopen = true }: { reopen?: boolean } = {},
  ): Promise<void> {
    await this.db.withTenant(at.tenant, async (tx) => {
      await lockJob(tx, at.tenant, at.job, me);
      if ((await tx.query(UNIT_LOCK_SQL, [at.tenant, at.unit])).length === 0) throw new NotFoundException();
      const changed = await work(tx, await readUnit(tx, at, me));
      if (reopen && changed !== false) await tx.query(REOPEN_SQL, [at.tenant, at.job, at.unit]);
    });
  }

  async #checks(at: At, u: UnitRow): Promise<Checks> {
    try {
      return await readChecks(this.clickhouse, { tenant: at.tenant, unit: at.unit, since: u.installed_at, wired: u.wired });
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) {
        throw new ServiceUnavailableException('Шалгалтын өгөгдөл түр уншигдахгүй байна', { cause: err });
      }
      throw err;
    }
  }

  /** Харуулах шалгалт. ClickHouse түр унавал `null`: хадгалагдсан холболт, зураг алдаа мэт харагдах ёсгүй. */
  async #visibleChecks(at: At, u: UnitRow): Promise<Checks | null> {
    try {
      return await this.#checks(at, u);
    } catch (err) {
      if (err instanceof ServiceUnavailableException) return null;
      throw err;
    }
  }

  async #view(me: Installer, at: At): Promise<InstallerUnitView> {
    const { u, photos } = await this.db.withTenant(at.tenant, async (tx) => ({
      u: await readUnit(tx, at, me),
      photos: await tx.query<PhotoRow>(PHOTOS_SQL, [at.tenant, at.job, at.unit]),
    }));
    return {
      id: u.id,
      name: u.name,
      plate_number: u.plate_number,
      type: u.type,
      active: u.active,
      device: u.device_id
        ? {
            id: u.device_id,
            identifier: u.device_identifier,
            model: u.model ?? u.protocol,
            model_id: u.model_id,
            installed_at: u.installed_at.toISOString(),
            mine: u.mine,
            sim_phone: u.sim_phone,
            sim_iccid: u.sim_iccid,
            replaced: u.replaced_identifier ? { identifier: u.replaced_identifier, model: u.replaced_model } : null,
          }
        : null,
      checks: u.device_id && u.mine ? await this.#visibleChecks(at, u) : null,
      photos: photos.map((p) => ({ ...p, created_at: p.created_at.toISOString() })),
      note: u.note,
      finished_at: u.finished_at?.toISOString() ?? null,
    };
  }
}

interface At {
  tenant: string;
  job: string;
  unit: string;
}

async function lockJob(tx: TenantTx, tenant: string, id: string, me: Installer): Promise<Job> {
  const [job] = await tx.query<Job>(JOB_LOCK_SQL, [tenant, id, me.id]);
  if (!job) throw new NotFoundException();
  return job;
}

async function readUnit(tx: TenantTx, at: At, me: Installer): Promise<UnitRow> {
  if ((await tx.query(JOB_SQL, [at.tenant, at.job, me.id])).length === 0) throw new NotFoundException();
  const [u] = await tx.query<UnitRow>(UNIT_SQL, [at.tenant, at.job, at.unit]);
  if (!u) throw new NotFoundException();
  return u;
}

async function log(
  tx: TenantTx,
  tenant: string,
  job: string,
  unit: string | null,
  kind: string,
  me: Installer,
  detail: object,
): Promise<void> {
  await tx.query(EVENT_SQL, [tenant, job, unit, kind, me.login, JSON.stringify(detail)]);
}

function takenMessage(constraint: string | undefined): string {
  // Уралдаан: түгжээтэй тул машин талын зөрчил гарах ёсгүй, SIM ба танигч л үлдэнэ.
  return constraint === 'devices_sim_iccid_active_key'
    ? 'Энэ SIM карт өөр төхөөрөмжид бүртгэлтэй байна'
    : constraint === 'devices_identifier_active_key'
      ? 'Энэ төхөөрөмж өөр машинд бүртгэлтэй байна. Дугаараа шалгаад, зөв бол ажил өгсөн хүндээ хэлнэ үү'
      : conflictMessage(constraint);
}
