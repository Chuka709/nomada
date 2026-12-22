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
  ServiceUnavailableException,
  StreamableFile,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { type ImageType, sniffImage } from '../common/image';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { ObjectStorage, StorageUnavailableError } from '../storage/object-storage';

// OpenAPI `listPlacePhotos` … `deletePlacePhoto` (M01): цэгийн зураг. Файл — объект санд (ADR-0007), бүртгэл — санд.
// Зургийг API-гаар дамжуулна: эрх хүсэлт бүрд шалгагдаж, объект сан гаднаас хаалттай хэвээр байна.
// Бичих дараалал: объект → бүртгэл. Устгах: бүртгэл → объект. Дундаа тасарвал бүртгэлгүй объект үлдэнэ, эсрэгээр
// (бүртгэлтэй ч файлгүй) болохгүй.

export const MAX_PHOTOS = 10;
/** Байгууллагын нийт зургийн хэмжээ. */
export const MAX_TENANT_BYTES = 5 * 1024 ** 3;

export interface PlacePhoto {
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
const view = (r: PhotoRow): PlacePhoto => ({ ...r, created_at: r.created_at.toISOString() });

export const photoKey = (tenantId: string, placeId: string, photoId: string): string =>
  `t/${tenantId}/places/${placeId}/${photoId}`;

const COLS = 'id::text AS id, content_type, size_bytes, created_at';
const PLACE_SQL = 'SELECT 1 FROM places WHERE tenant_id = $1 AND id = $2::uuid';
// Зэрэг нэмэх (тооны хязгаар) ба цэг устгахтай дараалуулна.
const PLACE_LOCK_SQL = `${PLACE_SQL} FOR UPDATE`;
const LIST_SQL = `SELECT ${COLS} FROM place_photos WHERE tenant_id = $1 AND place_id = $2::uuid ORDER BY created_at, id`;
const USAGE_SQL = `SELECT count(*) FILTER (WHERE place_id = $2::uuid)::int AS photos,
         COALESCE(sum(size_bytes), 0)::float8 AS bytes
    FROM place_photos WHERE tenant_id = $1`;
const INSERT_SQL = `INSERT INTO place_photos (id, tenant_id, place_id, content_type, size_bytes)
  VALUES ($3::uuid, $1, $2::uuid, $4, $5) RETURNING ${COLS}`;
const GET_SQL = `SELECT ${COLS} FROM place_photos WHERE tenant_id = $1 AND place_id = $2::uuid AND id = $3::uuid`;
const DELETE_SQL = `DELETE FROM place_photos WHERE tenant_id = $1 AND place_id = $2::uuid AND id = $3::uuid RETURNING 1`;

const Id = z.uuid();
function id(raw: string): string {
  const r = Id.safeParse(raw);
  if (!r.success) throw new NotFoundException();
  return r.data.toLowerCase();
}

function unavailable(err: unknown): never {
  if (err instanceof StorageUnavailableError) throw new ServiceUnavailableException('Объект сан боломжгүй', { cause: err });
  throw err;
}

@Controller('v1/places/:place_id/photos')
export class PlacePhotosController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  private static read(p: Principal): void {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
  }

  private static edit(p: Principal): void {
    if (!p.permissions.includes('geofences.edit')) throw new ForbiddenException();
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Param('place_id') rawPlace: string): Promise<{ data: PlacePhoto[] }> {
    PlacePhotosController.read(p);
    const place = id(rawPlace);
    const rows = await this.db.withTenant(p.tenantId, async (tx) => {
      if ((await tx.query(PLACE_SQL, [p.tenantId, place])).length === 0) throw new NotFoundException();
      return tx.query<PhotoRow>(LIST_SQL, [p.tenantId, place]);
    });
    return { data: rows.map(view) };
  }

  @Post()
  @HttpCode(201)
  async add(
    @CurrentPrincipal() p: Principal,
    @Param('place_id') rawPlace: string,
    @Body() body: unknown,
  ): Promise<PlacePhoto> {
    PlacePhotosController.edit(p);
    const place = id(rawPlace);
    if (!Buffer.isBuffer(body)) throw new UnsupportedMediaTypeException('image/jpeg, image/png эсвэл image/webp илгээнэ');
    const type = sniffImage(body);
    if (!type) throw new BadRequestException('Файл JPEG, PNG, WebP зураг биш');

    // Файлыг transaction-ы гадна бичнэ (сангийн холболтыг барихгүй); хязгаарыг өмнө нь ба түгжээтэй дахин шалгана.
    await this.db.withTenant(p.tenantId, (tx) => this.check(tx, PLACE_SQL, p.tenantId, place, body.length));
    const photo = randomUUID();
    const key = photoKey(p.tenantId, place, photo);
    await this.storage.put(key, body, type).catch(unavailable);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await this.check(tx, PLACE_LOCK_SQL, p.tenantId, place, body.length);
        const [row] = await tx.query<PhotoRow>(INSERT_SQL, [p.tenantId, place, photo, type, body.length]);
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
    @Param('place_id') rawPlace: string,
    @Param('photo_id') rawPhoto: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    PlacePhotosController.read(p);
    const place = id(rawPlace);
    const photo = id(rawPhoto);
    const [row] = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<PhotoRow>(GET_SQL, [p.tenantId, place, photo]),
    );
    if (!row) throw new NotFoundException();
    const file = await this.storage.get(photoKey(p.tenantId, place, photo)).catch(unavailable);
    if (!file) throw new NotFoundException();
    res.header('Content-Disposition', 'inline');
    return new StreamableFile(file, { type: row.content_type, length: file.length });
  }

  @Delete(':photo_id')
  @HttpCode(204)
  async remove(
    @CurrentPrincipal() p: Principal,
    @Param('place_id') rawPlace: string,
    @Param('photo_id') rawPhoto: string,
  ): Promise<void> {
    PlacePhotosController.edit(p);
    const place = id(rawPlace);
    const photo = id(rawPhoto);
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query(DELETE_SQL, [p.tenantId, place, photo]));
    if (rows.length === 0) throw new NotFoundException();
    await this.storage.removeQuietly([photoKey(p.tenantId, place, photo)]);
  }

  private async check(tx: TenantTx, placeSql: string, tenantId: string, place: string, size: number): Promise<void> {
    if ((await tx.query(placeSql, [tenantId, place])).length === 0) throw new NotFoundException();
    const [u] = await tx.query<{ photos: number; bytes: number }>(USAGE_SQL, [tenantId, place]);
    if ((u?.photos ?? 0) >= MAX_PHOTOS) throw new ConflictException(`Нэг цэгт ${String(MAX_PHOTOS)}-аас олон зураг болохгүй`);
    if ((u?.bytes ?? 0) + size > MAX_TENANT_BYTES) throw new ConflictException('Байгууллагын зургийн зай дүүрсэн');
  }
}
