import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Put,
  Res,
  StreamableFile,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { type ImageType, sniffImage } from '../common/image';
import { DatabaseService } from '../db/database.service';
import { unavailable } from '../storage/http';
import { ObjectStorage } from '../storage/object-storage';
import { need, pathId, requireDriver } from './shared';

// OpenAPI `getDriverPhoto`, `setDriverPhoto`, `deleteDriverPhoto` (M04): жолоочийн нэг зураг. Файл — объект санд
// (ADR-0007), API-гаар дамжина. Дараалал: шинэ объект → бүртгэл → хуучин объект устгах.

export const photoKey = (tenantId: string, driverId: string, photoId: string): string =>
  `t/${tenantId}/drivers/${driverId}/${photoId}`;

const LOCK_SQL = 'SELECT photo_id::text AS photo_id FROM drivers WHERE tenant_id = $1 AND id = $2::uuid FOR UPDATE';
const SET_SQL = 'UPDATE drivers SET photo_id = $3::uuid, photo_type = $4 WHERE tenant_id = $1 AND id = $2::uuid';
const GET_SQL = `SELECT photo_id::text AS photo_id, photo_type FROM drivers
   WHERE tenant_id = $1 AND id = $2::uuid AND photo_id IS NOT NULL`;

@Controller('v1/drivers/:driver_id/photo')
export class DriverPhotoController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  @Get()
  // Клиент `?v=<photo_id>` нэмдэг: зураг солигдоход хаяг солигдоно.
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async get(
    @CurrentPrincipal() p: Principal,
    @Param('driver_id') raw: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    need(p, 'drivers.view');
    const id = pathId(raw);
    const [row] = await this.db.withTenant(p.tenantId, async (tx) => {
      await requireDriver(tx, p, id);
      return tx.query<{ photo_id: string; photo_type: ImageType }>(GET_SQL, [p.tenantId, id]);
    });
    if (!row) throw new NotFoundException();
    const file = await this.storage.get(photoKey(p.tenantId, id, row.photo_id)).catch(unavailable);
    if (!file) throw new NotFoundException();
    res.header('Content-Disposition', 'inline');
    return new StreamableFile(file, { type: row.photo_type, length: file.length });
  }

  @Put()
  async set(
    @CurrentPrincipal() p: Principal,
    @Param('driver_id') raw: string,
    @Body() body: unknown,
  ): Promise<{ photo_id: string }> {
    need(p, 'drivers.manage');
    const id = pathId(raw);
    if (!Buffer.isBuffer(body)) throw new UnsupportedMediaTypeException('image/jpeg, image/png эсвэл image/webp илгээнэ');
    const type = sniffImage(body);
    if (!type) throw new BadRequestException('Файл JPEG, PNG, WebP зураг биш');
    await this.db.withTenant(p.tenantId, (tx) => requireDriver(tx, p, id));
    const photo = randomUUID();
    const key = photoKey(p.tenantId, id, photo);
    await this.storage.put(key, body, type).catch(unavailable);
    let old: string | null;
    try {
      old = await this.swap(p, id, photo, type);
    } catch (err) {
      await this.storage.removeQuietly([key]);
      throw err;
    }
    if (old) await this.storage.removeQuietly([photoKey(p.tenantId, id, old)]);
    return { photo_id: photo };
  }

  @Delete()
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string): Promise<void> {
    need(p, 'drivers.manage');
    const id = pathId(raw);
    const old = await this.swap(p, id, null, null);
    if (!old) throw new NotFoundException();
    await this.storage.removeQuietly([photoKey(p.tenantId, id, old)]);
  }

  /** Бүртгэлийг сольж, өмнөх зургийн id-г буцаана. */
  private swap(p: Principal, id: string, photo: string | null, type: ImageType | null): Promise<string | null> {
    return this.db.withTenant(p.tenantId, async (tx) => {
      await requireDriver(tx, p, id);
      const [row] = await tx.query<{ photo_id: string | null }>(LOCK_SQL, [p.tenantId, id]);
      if (!row) throw new NotFoundException();
      await tx.query(SET_SQL, [p.tenantId, id, photo, type]);
      return row.photo_id;
    });
  }
}
