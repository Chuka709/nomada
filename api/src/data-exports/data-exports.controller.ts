import {
  ConflictException, Controller, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, type StreamableFile,
} from '@nestjs/common';
import { AllowInactiveTenant, CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { pathId } from '../drivers/shared';
import { ObjectStorage } from '../storage/object-storage';
import { downloadExport } from './download';

// OpenAPI `listDataExports`, `requestDataExport`, `downloadDataExport` (M09): байгууллагын бүх өгөгдөл. Зөвхөн эзэн, гэрээ
// зогссон ч нээлттэй.

const LIST_SQL = `SELECT id::text, CASE WHEN status = 'ready' AND expires_at <= now() THEN 'expired' ELSE status END AS status,
    requested_by IS NULL AS by_support, units_done, units_total, bytes::float8 AS bytes, created_at, finished_at, expires_at
  FROM data_exports WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 5`;
const DELETE_AFTER_SQL = 'SELECT app.closing_date() AS at';
const REQUEST_SQL = 'SELECT app.request_data_export($1)::text AS id';

export interface DataExportView {
  id: string;
  status: 'queued' | 'running' | 'ready' | 'failed' | 'expired';
  by_support: boolean;
  units_done: number;
  units_total: number;
  bytes: number | null;
  created_at: Date;
  finished_at: Date | null;
  expires_at: Date | null;
}

function ownerOnly(p: Principal): void {
  if (p.role.builtin !== 'owner' || p.apiKey) throw new ForbiddenException('Зөвхөн байгууллагын эзэн бүх өгөгдлийг татна');
}

@AllowInactiveTenant()
@Controller('v1/data-exports')
export class DataExportsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: DataExportView[]; delete_after: Date | null }> {
    ownerOnly(p);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const data = await tx.query<DataExportView>(LIST_SQL, [p.tenantId]);
      const [closing] = await tx.query<{ at: Date | null }>(DELETE_AFTER_SQL);
      return { data, delete_after: closing?.at ?? null };
    });
  }

  @Post()
  @HttpCode(202)
  async request(@CurrentPrincipal() p: Principal): Promise<{ id: string }> {
    ownerOnly(p);
    try {
      const [row] = await this.db.withTenant(p.tenantId, (tx) => tx.query<{ id: string }>(REQUEST_SQL, [p.userId]));
      if (!row) throw new Error('request_data_export хоосон');
      return row;
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === '55000') throw new ConflictException('Өгөгдлийг аль хэдийн бэлдэж байна');
      if (code === '54000') throw new ConflictException('Сүүлийн 7 хоногт 3 удаа бэлдсэн байна. Бэлэн байгааг нь татна уу');
      throw err;
    }
  }

  @Get(':export_id/file')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async file(@CurrentPrincipal() p: Principal, @Param('export_id') raw: string): Promise<StreamableFile> {
    ownerOnly(p);
    const file = await downloadExport(this.db, this.storage, p.tenantId, pathId(raw), 'web');
    if (!file) throw new NotFoundException('Багцын хугацаа дууссан. Шинээр бэлдэнэ үү');
    return file;
  }
}
