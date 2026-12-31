import {
  BadRequestException,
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
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { ObjectStorage } from '../storage/object-storage';
import { documentFileKey } from './unit-documents.controller';
import { unitPhotoKey } from './unit-photos.controller';
import { pgError, UNIT_LIMIT_MESSAGE } from './units.controller';

// Машины архив (M06, ADR-0024 §1): `archiveUnit`, `restoreUnit`, `deleteUnit`, `listArchivedUnits`. Төлбөрөөс гарах
// цорын ганц арга. Архив = status 'deleted' + archived_at, тиймээс машин бусад бүх API-гаас шууд алга болно, түүх нь
// үлдэнэ. Төлбөрийн сарыг сангийн trigger бичнэ (20270120000100). Эрх `units.configure`; бүлгээр хязгаарлагдсан хүн
// зөвхөн өөрийн бүлгийн машиныг (архивлахад бүлгийн гишүүнчлэл хэвээр).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const ARCHIVE_SQL = `UPDATE units u SET status = 'deleted', deleted_at = now(), archived_at = now()
    FROM app.visible_unit_ids($2) v
   WHERE u.tenant_id = $1 AND u.id = $3::uuid AND v.unit_id = u.id AND u.status <> 'deleted'
   RETURNING u.archived_at`;

// Төхөөрөмж чөлөөлөгдөж өөр машинд холбогдоно. removed_at = archived_at (ижил now()): сэргээхэд яг энийг буцаана.
const RELEASE_DEVICE_SQL = `UPDATE devices SET removed_at = now(), updated_at = now()
   WHERE tenant_id = $1 AND unit_id = $2::uuid AND removed_at IS NULL RETURNING id::text AS id`;
const CANCEL_COMMANDS_SQL = `UPDATE device_commands SET status = 'cancelled', updated_at = now()
   WHERE tenant_id = $1 AND unit_id = $2::uuid AND status = 'queued'`;
const END_DRIVERS_SQL = `SELECT app.end_driver_assignment(a.id, $3::uuid) FROM driver_assignments a
   WHERE a.tenant_id = $1 AND a.unit_id = $2::uuid AND a.ended_at IS NULL`;

// Өнөөдөр, цаашдын дуусаагүй маршрут: машин нь алга болбол захиалга нь чимээгүй хүргэлтгүй үлдэнэ.
const OPEN_ROUTE_SQL = `SELECT r.service_date::text AS day FROM routes r JOIN tenants t ON t.id = r.tenant_id
   WHERE r.tenant_id = $1 AND r.unit_id = $2::uuid AND r.finished_at IS NULL
     AND r.service_date >= (now() AT TIME ZONE t.timezone)::date
   ORDER BY r.service_date LIMIT 1`;

// Архив дахь, хэрэглэгчид зөвшөөрөгдсөн машин: visible_unit_ids архивыг хасдаг тул ижил дүрмийг энд давтана.
const ALLOWED = `WITH RECURSIVE allowed AS (
    SELECT ug.group_id AS id FROM user_unit_groups ug WHERE ug.tenant_id = $1 AND ug.user_id = $2
    UNION
    SELECT c.id FROM unit_groups c JOIN allowed a ON c.parent_id = a.id WHERE c.tenant_id = $1
  ), archived AS (
    SELECT u.* FROM units u
     WHERE u.tenant_id = $1 AND u.archived_at IS NOT NULL
       AND ($3::boolean OR EXISTS (SELECT 1 FROM unit_group_members m JOIN allowed a ON a.id = m.group_id
                                    WHERE m.tenant_id = $1 AND m.unit_id = u.id))
  )`;
const LIST_SQL = `${ALLOWED}
  SELECT u.id::text AS id, u.name, u.plate_number, u.type, u.icon, u.color, u.created_at, u.archived_at,
         u.archived_at::text AS archived_ts
    FROM archived u
   WHERE ($4::text IS NULL OR strpos(lower(replace(concat_ws(' ', u.name, u.plate_number), ' ', '')), $4) > 0)
     AND ($5::timestamptz IS NULL OR (u.archived_at, u.id) < ($5::timestamptz, $6::uuid))
   ORDER BY u.archived_at DESC, u.id DESC LIMIT $7`;
const LOCK_ARCHIVED_SQL = `${ALLOWED}
  SELECT u.archived_at::text AS archived_ts FROM units u
   WHERE u.tenant_id = $1 AND u.id = $4::uuid AND u.id IN (SELECT id FROM archived) FOR NO KEY UPDATE OF u`;

const RESTORE_SQL = `UPDATE units SET status = 'active', deleted_at = NULL, archived_at = NULL
   WHERE tenant_id = $1 AND id = $2::uuid AND archived_at IS NOT NULL RETURNING 1`;
// Архивлахад салгасан төхөөрөмж өөр газар холбогдоогүй бол шинэ суурилуулалтаар: завсрын хугацаа түүхэнд үлдэнэ.
const REBIND_SQL = `INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, model, model_id, sim_phone,
                                         sim_iccid, sim_operator)
  SELECT d.tenant_id, d.unit_id, d.device_identifier, d.protocol, d.model, d.model_id, d.sim_phone, d.sim_iccid, d.sim_operator
    FROM devices d
   WHERE d.tenant_id = $1 AND d.unit_id = $2::uuid AND d.removed_at = $3::timestamptz
  ON CONFLICT DO NOTHING RETURNING 1`;

// external_id чөлөөлөгдөнө: зөв машиныг ижил дугаартай дахин нэмж болно.
const DELETE_SQL = `UPDATE units SET status = 'deleted', deleted_at = coalesce(deleted_at, now()), archived_at = NULL, external_id = NULL
   WHERE tenant_id = $1 AND id = $2::uuid AND created_at > now() - interval '24 hours' RETURNING 1`;

// Машины мөр үлддэг тул хамаарах бүртгэл өөрөө устахгүй.
const PHOTOS_SQL = 'DELETE FROM unit_photos WHERE tenant_id = $1 AND unit_id = $2::uuid RETURNING id::text AS id';
const FILES_SQL = `SELECT f.id::text AS id, f.document_id::text AS document_id FROM unit_document_files f
    JOIN unit_documents d ON d.tenant_id = f.tenant_id AND d.id = f.document_id
   WHERE d.tenant_id = $1 AND d.unit_id = $2::uuid`;
const MAINTENANCE_SQL = `WITH r AS (DELETE FROM maintenance_records WHERE tenant_id = $1 AND unit_id = $2::uuid)
  DELETE FROM maintenance_plans WHERE tenant_id = $1 AND unit_id = $2::uuid`;
const DOCUMENTS_SQL = 'DELETE FROM unit_documents WHERE tenant_id = $1 AND unit_id = $2::uuid';

const ListQuery = z.object({
  q: z.string().trim().max(100, 'q: 100 тэмдэгтээс урт').optional(),
  after: z.string().max(200, 'after: буруу cursor').optional(),
  limit: z.coerce.number('limit: тоо биш').int('limit: бүхэл тоо биш').min(1, 'limit: 1–200').max(200, 'limit: 1–200').default(50),
});

interface Row {
  id: string;
  name: string;
  plate_number: string | null;
  type: string;
  icon: string | null;
  color: string | null;
  created_at: Date;
  archived_at: Date;
  archived_ts: string;
}
export type ArchivedUnit = Omit<Row, 'created_at' | 'archived_at' | 'archived_ts'> & {
  created_at: string;
  archived_at: string;
};

function decode(cursor: string | undefined): { ts: string; id: string } | null {
  if (cursor === undefined) return null;
  const [ts, id, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (rest.length > 0 || !ts || !id || !UUID.test(id) || Number.isNaN(Date.parse(ts))) {
    throw new BadRequestException('after: буруу cursor');
  }
  return { ts, id };
}
/** Машинаас салгах бүх зүйл (төлөв нь аль хэдийн өөрчлөгдсөн). Буцаах: төхөөрөмж байсан эсэх. */
async function release(tx: TenantTx, p: Principal, id: string): Promise<boolean> {
  const [route] = await tx.query<{ day: string }>(OPEN_ROUTE_SQL, [p.tenantId, id]);
  if (route) {
    throw new ConflictException(`${route.day}-ний дуусаагүй маршруттай. Маршрутыг өөр машинд шилжүүлэх эсвэл устгана уу`);
  }
  const devices = await tx.query(RELEASE_DEVICE_SQL, [p.tenantId, id]);
  await tx.query(CANCEL_COMMANDS_SQL, [p.tenantId, id]);
  await tx.query(END_DRIVERS_SQL, [p.tenantId, id, p.userId]);
  return devices.length > 0;
}
const need = (p: Principal): void => {
  if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
};
function unitId(raw: string): string {
  const id = raw.toLowerCase();
  if (!UUID.test(id)) throw new BadRequestException('unit_id: UUID биш');
  return id;
}

@Controller('v1')
export class UnitArchiveController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  @SupportView()
  @Get('archived-units')
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: ArchivedUnit[]; next_cursor: string | null }> {
    need(p);
    const r = ListQuery.safeParse(query);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
    const q = r.data;
    const after = decode(q.after);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row>(LIST_SQL, [
        p.tenantId,
        p.userId,
        p.unitAccess === 'all',
        q.q ? q.q.toLowerCase().replaceAll(' ', '') : null,
        after?.ts ?? null,
        after?.id ?? null,
        q.limit + 1,
      ]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      data: page.map((u) => ({
        id: u.id,
        name: u.name,
        plate_number: u.plate_number,
        type: u.type,
        icon: u.icon,
        color: u.color,
        created_at: u.created_at.toISOString(),
        archived_at: u.archived_at.toISOString(),
      })),
      next_cursor:
        rows.length > q.limit && last ? Buffer.from(`${last.archived_ts}|${last.id}`, 'utf8').toString('base64url') : null,
    };
  }

  /** Төхөөрөмж, жолооч чөлөөлөгдөнө, хүлээгдэж буй команд цуцлагдана. Дуусаагүй маршруттай → 409, харагдахгүй → 404. */
  @Post('units/:unit_id/archive')
  @HttpCode(200)
  async archive(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') raw: string,
  ): Promise<{ archived_at: string; device_released: boolean }> {
    need(p);
    const id = unitId(raw);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const [u] = await tx.query<{ archived_at: Date }>(ARCHIVE_SQL, [p.tenantId, p.userId, id]);
      if (!u) throw new NotFoundException();
      return { archived_at: u.archived_at.toISOString(), device_released: await release(tx, p, id) };
    });
  }

  /** 409 — байгууллагын машины хязгаар. Төхөөрөмж нь чөлөөтэй бол буцаж холбогдоно. */
  @Post('units/:unit_id/restore')
  @HttpCode(200)
  async restore(@CurrentPrincipal() p: Principal, @Param('unit_id') raw: string): Promise<{ device_restored: boolean }> {
    need(p);
    const id = unitId(raw);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        const [u] = await tx.query<{ archived_ts: string }>(LOCK_ARCHIVED_SQL, [p.tenantId, p.userId, p.unitAccess === 'all', id]);
        if (!u) throw new NotFoundException();
        await tx.query(RESTORE_SQL, [p.tenantId, id]);
        const bound = await tx.query(REBIND_SQL, [p.tenantId, id, u.archived_ts]);
        return { device_restored: bound.length > 0 };
      });
    } catch (err) {
      const e = pgError(err);
      if (e.code === '23514' && e.constraint === 'units_tenant_unit_limit') throw new ConflictException(UNIT_LIMIT_MESSAGE);
      throw err;
    }
  }

  /** Буруу нэмснийг: бүртгэснээс хойш 24 цагт, төлбөргүй, сэргээхгүй, зураг, баримт нь хамт. Хугацаа өнгөрсөн → 409 (архивлана). */
  @Delete('units/:unit_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('unit_id') raw: string): Promise<void> {
    need(p);
    const id = unitId(raw);
    const files = await this.db.withTenant(p.tenantId, async (tx) => {
      const live = await tx.query('SELECT 1 FROM app.visible_unit_ids($1) v WHERE v.unit_id = $2::uuid', [p.userId, id]);
      if (live.length === 0) {
        const args = [p.tenantId, p.userId, p.unitAccess === 'all', id];
        if ((await tx.query(LOCK_ARCHIVED_SQL, args)).length === 0) throw new NotFoundException();
      }
      if ((await tx.query(DELETE_SQL, [p.tenantId, id])).length === 0) {
        throw new ConflictException('Бүртгэснээс хойш 24 цаг өнгөрсөн машиныг устгахгүй. Архивлана уу');
      }
      await release(tx, p, id);
      const photos = await tx.query<{ id: string }>(PHOTOS_SQL, [p.tenantId, id]);
      const documents = await tx.query<{ id: string; document_id: string }>(FILES_SQL, [p.tenantId, id]);
      await tx.query(DOCUMENTS_SQL, [p.tenantId, id]);
      await tx.query(MAINTENANCE_SQL, [p.tenantId, id]);
      return [
        ...photos.map((x) => unitPhotoKey(p.tenantId, id, x.id)),
        ...documents.map((x) => documentFileKey(p.tenantId, x.document_id, x.id)),
      ];
    });
    if (files.length > 0) await this.storage.removeQuietly(files);
  }
}
