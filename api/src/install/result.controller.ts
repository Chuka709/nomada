import { Controller, Get, Header, Inject, NotFoundException, Param, Res, type StreamableFile } from '@nestjs/common';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import type { ImageType } from '../common/image';
import { DatabaseService } from '../db/database.service';
import { pathId } from '../drivers/shared';
import { ObjectStorage } from '../storage/object-storage';
import type { Checks } from './checks';
import type { JobView } from './job-view';
import { one } from './jobs.controller';
import { installationPhotoKey, type PhotoKind, sendPhoto } from './photos';
import { needConfigure } from './shared';

// OpenAPI `getInstallationResult`, `getInstallationPhoto` (ADR-0023 §4): менежер дүн, зураг, тайлбар, үйлдлийн бүртгэлийг харна.
// Ажил харагдах эсэх нь `getInstallationJob`-той ижил (`one`).

// Машин бүрд энэ ажлаар хамгийн сүүлд холбосон төхөөрөмж; салгасан бол `removed_at`-тай.
const UNITS_SQL = `SELECT u.id::text AS id, u.name, u.plate_number, ju.added, ju.note, ju.checks, ju.finished_at,
         w.device,
         coalesce((SELECT json_agg(json_build_object('id', p.id, 'kind', p.kind, 'created_at', p.created_at) ORDER BY p.created_at, p.id)
            FROM installation_photos p WHERE p.tenant_id = ju.tenant_id AND p.job_id = ju.job_id AND p.unit_id = ju.unit_id), '[]') AS photos
    FROM installation_job_units ju
    JOIN units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id AND u.status <> 'deleted'
    LEFT JOIN LATERAL (SELECT json_build_object('identifier', d.device_identifier, 'model', coalesce(d.model, d.protocol),
              'sim_phone', d.sim_phone, 'sim_iccid', d.sim_iccid, 'installed_at', d.installed_at, 'removed_at', d.removed_at,
              'replaced', r.device_identifier) AS device
         FROM installation_devices i JOIN devices d ON d.tenant_id = i.tenant_id AND d.id = i.device_id
         LEFT JOIN devices r ON r.tenant_id = i.tenant_id AND r.id = i.replaced_id
        WHERE i.tenant_id = ju.tenant_id AND i.job_id = ju.job_id AND i.unit_id = ju.unit_id
        ORDER BY i.installed_at DESC, i.id LIMIT 1) w ON true
   WHERE ju.tenant_id = $1 AND ju.job_id = $2::uuid
   ORDER BY u.name, u.id`;
const EVENTS_SQL = `SELECT e.kind, u.name AS unit, e.installer_login AS phone, e.detail, e.at
    FROM installation_events e LEFT JOIN units u ON u.tenant_id = e.tenant_id AND u.id = e.unit_id
   WHERE e.tenant_id = $1 AND e.job_id = $2::uuid ORDER BY e.id DESC LIMIT 500`;
const PHOTO_SQL = `SELECT content_type FROM installation_photos p
    JOIN units u ON u.tenant_id = p.tenant_id AND u.id = p.unit_id AND u.status <> 'deleted'
   WHERE p.tenant_id = $1 AND p.job_id = $2::uuid AND p.id = $3::uuid`;

interface UnitResult {
  id: string;
  name: string;
  plate_number: string | null;
  added: boolean;
  note: string | null;
  checks: Checks | null;
  finished_at: string | null;
  device: {
    identifier: string;
    model: string;
    sim_phone: string | null;
    sim_iccid: string | null;
    installed_at: string;
    removed_at: string | null;
    replaced: string | null;
  } | null;
  photos: { id: string; kind: PhotoKind; created_at: string }[];
}
interface EventRow {
  kind: string;
  unit: string | null;
  phone: string;
  detail: Record<string, unknown>;
  at: Date;
}
export interface JobResult {
  job: JobView;
  units: UnitResult[];
  /** Шинэ нь эхэнд. */
  events: (Omit<EventRow, 'at'> & { at: string })[];
}

@Controller('v1/installation-jobs/:job_id')
export class InstallationResultController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  @Get('result')
  @Header('Cache-Control', 'no-store')
  async result(@CurrentPrincipal() p: Principal, @Param('job_id') raw: string): Promise<JobResult> {
    needConfigure(p);
    const id = pathId(raw);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const job = await one(tx, p, id);
      const units = await tx.query<Omit<UnitResult, 'finished_at'> & { finished_at: Date | null }>(UNITS_SQL, [p.tenantId, id]);
      const events = await tx.query<EventRow>(EVENTS_SQL, [p.tenantId, id]);
      return {
        job,
        units: units.map((u) => ({ ...u, finished_at: u.finished_at?.toISOString() ?? null })),
        events: events.map((e) => ({ ...e, at: e.at.toISOString() })),
      };
    });
  }

  @Get('photos/:photo_id')
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async photo(
    @CurrentPrincipal() p: Principal,
    @Param('job_id') rawJob: string,
    @Param('photo_id') rawPhoto: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    needConfigure(p);
    const id = pathId(rawJob);
    const photo = pathId(rawPhoto);
    const type = await this.db.withTenant(p.tenantId, async (tx) => {
      await one(tx, p, id);
      const [row] = await tx.query<{ content_type: ImageType }>(PHOTO_SQL, [p.tenantId, id, photo]);
      if (!row) throw new NotFoundException();
      return row.content_type;
    });
    return sendPhoto(this.storage, installationPhotoKey(p.tenantId, id, photo), type, res);
  }
}
