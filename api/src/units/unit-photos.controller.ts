import { randomUUID } from 'node:crypto';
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
  Post,
  Res,
  StreamableFile,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { type ImageType, sniffImage } from '../common/image';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { unavailable } from '../storage/http';
import { ObjectStorage } from '../storage/object-storage';

// OpenAPI `listUnitPhotos` … `deleteUnitPhoto` (M06): машины зураг. Харагдахгүй (бүлэг, архив) машин — 404.
// Файл: объект → бүртгэл; устгах: бүртгэл → объект (place-photos-той ижил).

export const MAX_PHOTOS = 10;
/** Байгууллагын нийт зургийн хэмжээ. */
export const MAX_TENANT_BYTES = 5 * 1024 ** 3;

export interface UnitPhoto {
  id: string;
  content_type: ImageType;
  size_bytes: number;
  created_at: string;
}
interface PhotoRow {
  id: string;
  content_type: ImageType;
  size_bytes: number;
  created_at: Date;
}
const view = (r: PhotoRow): UnitPhoto => ({ ...r, created_at: r.created_at.toISOString() });

export const unitPhotoKey = (tenantId: string, unitId: string, photoId: string): string =>
  `t/${tenantId}/units/${unitId}/${photoId}`;

const COLS = 'id::text AS id, content_type, size_bytes, created_at';
const UNIT_SQL = `SELECT 1 FROM units u WHERE u.tenant_id = $1 AND u.id = $2::uuid
     AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($3))`;
// Зэрэг нэмэх (тооны хязгаар), архивлахтай дараалуулна.
const LOCK_SQL = `${UNIT_SQL} FOR NO KEY UPDATE OF u`;
const LIST_SQL = `SELECT ${COLS} FROM unit_photos WHERE tenant_id = $1 AND unit_id = $2::uuid ORDER BY created_at, id`;
const USAGE_SQL = `SELECT count(*) FILTER (WHERE unit_id = $2::uuid)::int AS photos,
         COALESCE(sum(size_bytes), 0)::float8 AS bytes
    FROM unit_photos WHERE tenant_id = $1`;
const INSERT_SQL = `INSERT INTO unit_photos (id, tenant_id, unit_id, content_type, size_bytes)
  VALUES ($3::uuid, $1, $2::uuid, $4, $5) RETURNING ${COLS}`;
const GET_SQL = `SELECT ${COLS} FROM unit_photos WHERE tenant_id = $1 AND unit_id = $2::uuid AND id = $3::uuid`;
const DELETE_SQL = `DELETE FROM unit_photos WHERE tenant_id = $1 AND unit_id = $2::uuid AND id = $3::uuid RETURNING 1`;

const Id = z.uuid();
function id(raw: string): string {
  const r = Id.safeParse(raw);
  if (!r.success) throw new NotFoundException();
  return r.data.toLowerCase();
}

@Controller('v1/units/:unit_id/photos')
export class UnitPhotosController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  private static read(p: Principal): void {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
  }

  private static edit(p: Principal): void {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Param('unit_id') rawUnit: string): Promise<{ data: UnitPhoto[] }> {
    UnitPhotosController.read(p);
    const unit = id(rawUnit);
    const rows = await this.db.withTenant(p.tenantId, async (tx) => {
      if ((await tx.query(UNIT_SQL, [p.tenantId, unit, p.userId])).length === 0) throw new NotFoundException();
      return tx.query<PhotoRow>(LIST_SQL, [p.tenantId, unit]);
    });
    return { data: rows.map(view) };
  }

  @Post()
  @HttpCode(201)
  async add(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') rawUnit: string,
    @Body() body: unknown,
  ): Promise<UnitPhoto> {
    UnitPhotosController.edit(p);
    const unit = id(rawUnit);
    if (!Buffer.isBuffer(body)) throw new UnsupportedMediaTypeException('image/jpeg, image/png эсвэл image/webp илгээнэ');
    const type = sniffImage(body);
    if (!type) throw new BadRequestException('Файл JPEG, PNG, WebP зураг биш');

    // Файлыг transaction-ы гадна бичнэ (сангийн холболтыг барихгүй); хязгаарыг өмнө нь ба түгжээтэй дахин шалгана.
    await this.db.withTenant(p.tenantId, (tx) => this.check(tx, UNIT_SQL, p, unit, body.length));
    const photo = randomUUID();
    const key = unitPhotoKey(p.tenantId, unit, photo);
    await this.storage.put(key, body, type).catch(unavailable);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await this.check(tx, LOCK_SQL, p, unit, body.length);
        const [row] = await tx.query<PhotoRow>(INSERT_SQL, [p.tenantId, unit, photo, type, body.length]);
        if (!row) throw new Error('INSERT RETURNING хоосон');
        return view(row);
      });
    } catch (err) {
      await this.storage.removeQuietly([key]);
      throw err;
    }
  }

  @Get(':photo_id')
  // Зураг өөрчлөгддөггүй (шинэ зураг — шинэ id); хувийн кэш л.
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async get(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') rawUnit: string,
    @Param('photo_id') rawPhoto: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    UnitPhotosController.read(p);
    const unit = id(rawUnit);
    const photo = id(rawPhoto);
    const [row] = await this.db.withTenant(p.tenantId, async (tx) => {
      if ((await tx.query(UNIT_SQL, [p.tenantId, unit, p.userId])).length === 0) throw new NotFoundException();
      return tx.query<PhotoRow>(GET_SQL, [p.tenantId, unit, photo]);
    });
    if (!row) throw new NotFoundException();
    const file = await this.storage.get(unitPhotoKey(p.tenantId, unit, photo)).catch(unavailable);
    if (!file) throw new NotFoundException();
    res.header('Content-Disposition', 'inline');
    return new StreamableFile(file, { type: row.content_type, length: file.length });
  }

  @Delete(':photo_id')
  @HttpCode(204)
  async remove(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') rawUnit: string,
    @Param('photo_id') rawPhoto: string,
  ): Promise<void> {
    UnitPhotosController.edit(p);
    const unit = id(rawUnit);
    const photo = id(rawPhoto);
    const rows = await this.db.withTenant(p.tenantId, async (tx) => {
      if ((await tx.query(LOCK_SQL, [p.tenantId, unit, p.userId])).length === 0) throw new NotFoundException();
      return tx.query(DELETE_SQL, [p.tenantId, unit, photo]);
    });
    if (rows.length === 0) throw new NotFoundException();
    await this.storage.removeQuietly([unitPhotoKey(p.tenantId, unit, photo)]);
  }

  private async check(tx: TenantTx, unitSql: string, p: Principal, unit: string, size: number): Promise<void> {
    if ((await tx.query(unitSql, [p.tenantId, unit, p.userId])).length === 0) throw new NotFoundException();
    const [u] = await tx.query<{ photos: number; bytes: number }>(USAGE_SQL, [p.tenantId, unit]);
    if ((u?.photos ?? 0) >= MAX_PHOTOS) throw new ConflictException(`Нэг машинд ${String(MAX_PHOTOS)}-аас олон зураг болохгүй`);
    if ((u?.bytes ?? 0) + size > MAX_TENANT_BYTES) throw new ConflictException('Байгууллагын зургийн зай дүүрсэн');
  }
}
