import { BadRequestException, Controller, Get, Header, Inject, NotFoundException, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { READ_KINDS, type ReadKind } from '../auth/api-key';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { parse } from '../drivers/shared';
import { manage } from '../users/access';

// OpenAPI `listApiKeyReads`, `listApiKeyReadUnits` (ADR-0047): түлхүүрээр юу гадагш гарсан. Бичдэг нь auth/key-reads.ts. IP хаягтай тул
// `@SupportView()` байхгүй. Цуцалсан түлхүүрийнх ч гарна: алдагдсан түлхүүрийг шалгахад хэрэгтэй.

const Id = (name: string) => z.guid({ error: `${name}: UUID биш` }).toLowerCase();
const ListQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  after: z.string().max(200).optional(),
  api_key_id: Id('api_key_id').optional(),
  unit_id: Id('unit_id').optional(),
  kind: z.enum(READ_KINDS, { error: 'kind буруу' }).optional(),
});
const UnitsQuery = z.strictObject({
  limit: z.coerce.number().int().min(1).max(1000).default(200),
  after: z.string().max(1000).optional(),
});

const LIST_SQL = `SELECT r.id::text AS id, r.day::text AS day, r.kind, r.data_from::text AS data_from, r.data_to::text AS data_to, r.first_at, r.first_at::text AS first_ts, r.last_at,
    r.requests::float8 AS requests, r.records::float8 AS records, cardinality(r.unit_ids) AS unit_count,
    ARRAY(SELECT host(i) FROM unnest(r.ips) i) AS ips, k.id::text AS key_id, k.name AS key_name, k.revoked_at IS NOT NULL AS revoked
  FROM api_key_reads r JOIN api_keys k ON k.tenant_id = r.tenant_id AND k.id = r.api_key_id
 WHERE r.tenant_id = $1 AND ($2::uuid IS NULL OR r.api_key_id = $2) AND ($3::uuid IS NULL OR r.unit_ids @> ARRAY[$3::uuid])
   AND ($4::text IS NULL OR r.kind = $4) AND ($5::date IS NULL OR (r.day, r.first_at, r.id) < ($5::date, $6::timestamptz, $7::uuid))
 ORDER BY r.day DESC, r.first_at DESC, r.id DESC LIMIT $8`;
const EXISTS_SQL = 'SELECT 1 FROM api_key_reads WHERE tenant_id = $1 AND id = $2';
// Энд `visible_unit_ids` биш: архивласан машиных ч гарсан байсан. Дуудагч нь бүх машиныг хардаг (`manage`).
const UNITS_SQL = `SELECT u.id::text AS id, u.name, u.plate_number
  FROM units u WHERE u.tenant_id = $1 AND u.id = ANY((SELECT r.unit_ids FROM api_key_reads r WHERE r.tenant_id = $1 AND r.id = $2)::uuid[])
   AND ($3::text IS NULL OR (u.name, u.id) > ($3::text, $4::uuid))
 ORDER BY u.name, u.id LIMIT $5`;

interface Row {
  id: string;
  day: string;
  kind: ReadKind;
  data_from: string | null;
  data_to: string | null;
  first_at: Date;
  /** Микросекундтэй: cursor. */
  first_ts: string;
  last_at: Date;
  requests: number;
  records: number;
  unit_count: number;
  ips: string[];
  key_id: string;
  key_name: string;
  revoked: boolean;
}
export interface ApiKeyRead {
  id: string;
  api_key: { id: string; name: string; revoked: boolean };
  day: string;
  kind: ReadKind;
  data_from: string | null;
  data_to: string | null;
  first_at: string;
  last_at: string;
  requests: number;
  records: number;
  unit_count: number;
  ips: string[];
}
export interface ReadUnit {
  id: string;
  name: string;
  plate_number: string | null;
}

const encodeCursor = (...v: string[]): string => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');
function decodeCursor<T extends z.ZodType>(schema: T, raw: string): z.infer<T> {
  try {
    return schema.parse(JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')));
  } catch {
    throw new BadRequestException('after буруу');
  }
}
const DayCursor = z.tuple([z.iso.date(), z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d(:\d\d)?$/), z.guid()]);
const NameCursor = z.tuple([z.string(), z.guid()]);

@NeedsModule('integration')
@Controller('v1/api-key-reads')
export class ApiKeyReadsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: ApiKeyRead[]; next_cursor: string | null }> {
    manage(p);
    const q = parse(ListQuery, query);
    const [day, first, id] = q.after === undefined ? [null, null, null] : decodeCursor(DayCursor, q.after);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row>(LIST_SQL, [p.tenantId, q.api_key_id ?? null, q.unit_id ?? null, q.kind ?? null, day, first, id, q.limit + 1]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page.map(view), next_cursor: rows.length > q.limit && last ? encodeCursor(last.day, last.first_ts, last.id) : null };
  }

  @Get(':read_id/units')
  @Header('Cache-Control', 'no-store')
  async units(
    @CurrentPrincipal() p: Principal,
    @Param('read_id') raw: string,
    @Query() query: unknown,
  ): Promise<{ data: ReadUnit[]; next_cursor: string | null }> {
    manage(p);
    const read = parse(Id('read_id'), raw);
    const q = parse(UnitsQuery, query);
    const [name, id] = q.after === undefined ? [null, null] : decodeCursor(NameCursor, q.after);
    const rows = await this.db.withTenant(p.tenantId, async (tx) => {
      if ((await tx.query(EXISTS_SQL, [p.tenantId, read])).length === 0) throw new NotFoundException();
      return tx.query<ReadUnit>(UNITS_SQL, [p.tenantId, read, name, id, q.limit + 1]);
    });
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page, next_cursor: rows.length > q.limit && last ? encodeCursor(last.name, last.id) : null };
  }
}

const view = (r: Row): ApiKeyRead => ({
  id: r.id,
  api_key: { id: r.key_id, name: r.key_name, revoked: r.revoked },
  day: r.day,
  kind: r.kind,
  data_from: r.data_from,
  data_to: r.data_to,
  first_at: r.first_at.toISOString(),
  last_at: r.last_at.toISOString(),
  requests: r.requests,
  records: r.records,
  unit_count: r.unit_count,
  ips: r.ips,
});
