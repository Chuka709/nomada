import { Readable } from 'node:stream';
import { StreamableFile } from '@nestjs/common';
import { recordExport } from '../audit/exports';
import type { DatabaseService } from '../db/database.service';
import { Zone } from '../reports/zone';
import type { ObjectStorage } from '../storage/object-storage';
import { fileSafe } from './datasets';
import { planZip, type ZipFile } from './zip-stream';

const EXPORT_SQL = `SELECT e.created_at, e.bytes::float8 AS bytes, t.name, t.timezone FROM data_exports e JOIN tenants t ON t.id = e.tenant_id
 WHERE e.tenant_id = $1 AND e.id = $2 AND e.status = 'ready' AND e.expires_at > now()`;
// Байршлын түүх хамгийн ард: жижиг файлууд татагдаж дуусаагүй архиваас ч нээгдэнэ.
const FILES_SQL = `SELECT name, crc::float8 AS crc, size::float8 AS size, packed::float8 AS packed, parts FROM data_export_files
 WHERE tenant_id = $1 AND export_id = $2 ORDER BY slot LIKE 'history:%', name COLLATE "C"`;

/** Бэлэн багцыг ZIP болгож дамжуулна; байхгүй, хугацаа нь дууссан бол `null`. Татсаныг эхлэхээс өмнө бүртгэнэ. */
export async function downloadExport(
  db: DatabaseService, storage: ObjectStorage, tenantId: string, id: string, via: 'web' | 'link',
): Promise<StreamableFile | null> {
  const found = await db.withTenant(tenantId, async (tx) => {
    const [e] = await tx.query<{ created_at: Date; bytes: number; name: string; timezone: string }>(EXPORT_SQL, [tenantId, id]);
    if (!e) return null;
    const files = await tx.query<ZipFile>(FILES_SQL, [tenantId, id]);
    await recordExport(tx, { type: 'data_export', id, name: 'Байгууллагын бүх өгөгдөл', details: { format: 'zip', via, bytes: e.bytes } });
    return { ...e, files };
  });
  if (!found) return null;
  const zone = new Zone(found.timezone);
  const at = found.created_at.getTime();
  const zip = planZip(found.files, zone.local(at));
  const body = zip.stream(async (key) => {
    const part = await storage.get(key);
    if (!part) throw new Error(`Багцын хэсэг алга: ${key}`);
    return part;
  });
  const name = `${fileSafe(found.name)} ${zone.date(at)}.zip`;
  return new StreamableFile(Readable.from(body, { objectMode: false }), {
    type: 'application/zip',
    disposition: `attachment; filename="nomada-export.zip"; filename*=UTF-8''${encodeURIComponent(name)}`,
    length: zip.length,
  });
}
