import { randomUUID } from 'node:crypto';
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
  Logger,
  NotFoundException,
  Param,
  Post,
  Res,
  StreamableFile,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowApiKey, reads } from '../auth/api-key';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { type ImageType, sniffImage } from '../common/image';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { unavailable } from '../storage/http';
import { ObjectStorage } from '../storage/object-storage';

// OpenAPI `addOrderFile`, `getOrderFile` (M07, ADR-0021 §6): баталгааны зураг, гарын үсэг. Нийтийн холбоосгүй, API-аар л
// уншина. Эхлээд файлаа илгээж, дараа нь баталгаанд id-гаар нь хавсаргана; хавсаргаагүй нь 7 хоногийн дараа устана.

const MAX_FILES = 50;
export const orderFileKey = (tenant: string, order: string, file: string): string => `t/${tenant}/orders/${order}/${file}`;

const VISIBLE = `o.tenant_id = $1 AND o.id = $2::uuid
     AND (o.route_id IS NULL OR o.route_id IN (SELECT v.route_id FROM app.visible_route_ids($3::uuid) v))`;
const COUNT_SQL = `SELECT (SELECT count(*)::int FROM order_files f WHERE f.tenant_id = o.tenant_id AND f.order_id = o.id) AS n
    FROM orders o WHERE ${VISIBLE}`;
const INSERT_SQL = `INSERT INTO order_files (id, tenant_id, order_id, content_type, size_bytes, created_by)
  VALUES ($1::uuid, $2, $3::uuid, $4, $5, $6::uuid)`;
const GET_SQL = `SELECT f.content_type FROM order_files f JOIN orders o ON o.tenant_id = f.tenant_id AND o.id = f.order_id
   WHERE ${VISIBLE} AND f.id = $4::uuid`;
const CLEAN_SQL = `DELETE FROM order_files WHERE tenant_id = $1 AND NOT attached AND id IN (
    SELECT f.id FROM order_files f WHERE f.tenant_id = $1 AND NOT f.attached AND f.created_at < now() - interval '7 days'
     ORDER BY f.created_at LIMIT 100 FOR UPDATE SKIP LOCKED)
  RETURNING id::text AS id, order_id::text AS "order"`;

function id(name: string, raw: string): string {
  const r = z.guid().safeParse(raw);
  if (!r.success) throw new BadRequestException(`${name}: UUID биш`);
  return r.data.toLowerCase();
}

@NeedsModule('delivery')
@Controller('v1/orders/:order_id/files')
export class OrderFilesController {
  readonly #log = new Logger('OrderFiles');

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('orders.manage')) throw new ForbiddenException();
  }

  @Post()
  @HttpCode(201)
  async add(@CurrentPrincipal() p: Principal, @Param('order_id') raw: string, @Body() body: unknown): Promise<{ id: string }> {
    OrderFilesController.allow(p);
    const order = id('order_id', raw);
    if (!Buffer.isBuffer(body)) throw new UnsupportedMediaTypeException('image/jpeg, image/png эсвэл image/webp илгээнэ');
    const type = sniffImage(body);
    if (!type) throw new BadRequestException('Файл JPEG, PNG, WebP зураг биш');
    await this.db.withTenant(p.tenantId, (tx) => this.check(tx, p, order));
    const file = randomUUID();
    const key = orderFileKey(p.tenantId, order, file);
    // Сангийн холболтыг барихгүйгээр transaction-ы гадна бичнэ.
    await this.storage.put(key, body, type).catch(unavailable);
    try {
      await this.db.withTenant(p.tenantId, async (tx) => {
        await this.check(tx, p, order);
        await tx.query(INSERT_SQL, [file, p.tenantId, order, type, body.length, p.userId]);
      });
    } catch (err) {
      await this.storage.removeQuietly([key]);
      throw err;
    }
    await this.clean(p.tenantId);
    return { id: file };
  }

  @Get(':file_id')
  @AllowApiKey('orders:read', reads('order_files'))
  // Файл өөрчлөгддөггүй; хувийн кэш л.
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async get(
    @CurrentPrincipal() p: Principal,
    @Param('order_id') raw: string,
    @Param('file_id') rawFile: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    OrderFilesController.allow(p);
    const order = id('order_id', raw);
    const file = id('file_id', rawFile);
    const [row] = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ content_type: ImageType }>(GET_SQL, [p.tenantId, order, p.userId, file]),
    );
    if (!row) throw new NotFoundException();
    const bytes = await this.storage.get(orderFileKey(p.tenantId, order, file)).catch(unavailable);
    if (!bytes) throw new NotFoundException();
    res.header('Content-Disposition', 'inline');
    return new StreamableFile(bytes, { type: row.content_type, length: bytes.length });
  }

  private async check(tx: TenantTx, p: Principal, order: string): Promise<void> {
    const [o] = await tx.query<{ n: number }>(COUNT_SQL, [p.tenantId, order, p.userId]);
    if (!o) throw new NotFoundException();
    if (o.n >= MAX_FILES) throw new ConflictException(`Нэг захиалгад ${String(MAX_FILES)}-аас олон файл болохгүй`);
  }

  /** Маягтыг хаасан, сүлжээ тасарсан үед үлдсэн файлууд. */
  private async clean(tenantId: string): Promise<void> {
    try {
      const old = await this.db.withTenant(tenantId, (tx) => tx.query<{ id: string; order: string }>(CLEAN_SQL, [tenantId]));
      if (old.length > 0) await this.storage.removeQuietly(old.map((f) => orderFileKey(tenantId, f.order, f.id)));
    } catch (err) {
      this.#log.warn(`хуучин файл цэвэрлэсэнгүй: ${String(err)}`);
    }
  }
}
