import { Controller, Get, Header, Inject, Query } from '@nestjs/common';
import { z } from 'zod';
import type { Permission } from '../access/builtin-roles';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { parse } from '../drivers/shared';
import { manage } from '../users/access';

// OpenAPI `listAuditLog` (M09): байгууллагын тохиргоонд хэн, хэзээ, юуг өөрчилсөн, ямар файл татсан. Бичлэгийг сангийн trigger үүсгэнэ
// (…_audit_log.sql; татсаныг exports.ts); энд зөвхөн уншина. Бүх машиныг хардаг, хэрэглэгч удирддаг хүнд нээлттэй.

/** Объектын төрөл → түүнийг харахад хэрэгтэй эрх: бүртгэлээр дамжуулж өөрт хаалттай зүйлийг харуулахгүй. */
const OBJECTS = {
  tenant: null,
  user: null,
  role: null,
  api_key: null,
  webhook: null,
  unit: 'positions.view',
  unit_group: 'positions.view',
  unit_field: 'positions.view',
  unit_sensor: 'positions.view',
  device: 'units.configure',
  device_command: 'units.configure',
  installation_job: 'units.configure',
  unit_template: 'units.configure',
  unit_document: 'units.configure',
  maintenance_plan: 'units.configure',
  maintenance_record: 'units.configure',
  driver: 'drivers.view',
  driver_field: 'drivers.view',
  place: 'positions.view',
  place_field: 'positions.view',
  geofence: 'positions.view',
  geofence_group: 'positions.view',
  alert_rule: 'positions.view',
  report_template: 'reports.view',
  report_schedule: 'reports.view',
  // Татсан файл (`action: export`).
  report: 'reports.view',
  unit_messages: 'positions.view',
  data_export: null,
  // Дэмжлэгийн ажилтан хэрэглэгчээр нэвтэрч харсан (ADR-0030).
  support_view: null,
  route: 'orders.manage',
  share_link: 'orders.manage',
  module: null,
  // Тэмдэглэл, татгалзсан шалтгаан.
  module_request: 'billing.manage',
} as const satisfies Record<string, Permission | null>;
type ObjectType = keyof typeof OBJECTS;
export const AUDIT_OBJECTS = Object.keys(OBJECTS) as ObjectType[];

/** Олон гишүүнтэй өөрчлөлтийн харуулах нэрийн тоо; бүтэн тоо нь `…_count`-д. */
const MAX_NAMES = 20;

const Time = z.iso.datetime({ offset: true, error: 'from, to: ISO 8601 цаг' });
const ListQuery = z
  .strictObject({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    after: z.string().regex(/^\d{1,18}$/, { error: 'after буруу' }).optional(),
    from: Time.optional(),
    to: Time.optional(),
    object_type: z.enum(AUDIT_OBJECTS as [ObjectType, ...ObjectType[]], { error: 'object_type буруу' }).optional(),
    object_id: z.string().min(1).max(100).optional(),
    action: z.enum(['create', 'update', 'delete', 'restore', 'export'], { error: 'action буруу' }).optional(),
    actor_kind: z.enum(['user', 'api_key', 'installer', 'support', 'system'], { error: 'actor_kind буруу' }).optional(),
    actor_id: z.uuid({ error: 'actor_id буруу' }).optional(),
    q: z.string().trim().min(1).max(100).optional(),
  })
  .refine((q) => !q.from || !q.to || Date.parse(q.from) < Date.parse(q.to), { error: 'from нь to-оос өмнө байна' });

const LIST_SQL = `SELECT l.id::text AS id, l.at, l.actor_kind, l.actor_id::text AS actor_id, l.actor_name, l.action,
    l.object_type, l.object_id, l.object_name, l.changes
  FROM audit_log l
 WHERE l.tenant_id = $1 AND l.object_type = ANY($2::text[])
   AND ($3::bigint IS NULL OR l.id < $3::bigint)
   AND ($4::timestamptz IS NULL OR l.at >= $4::timestamptz) AND ($5::timestamptz IS NULL OR l.at < $5::timestamptz)
   AND ($6::text IS NULL OR l.object_id = $6::text) AND ($7::text IS NULL OR l.action = $7::text)
   AND ($8::text IS NULL OR l.actor_kind = $8::text) AND ($9::uuid IS NULL OR l.actor_id = $9::uuid)
   AND ($10::text IS NULL OR l.object_name ILIKE $10::text)
 ORDER BY l.id DESC LIMIT $11`;
const ZONE_SQL = 'SELECT timezone FROM tenants WHERE id = $1';

interface Named {
  id: string;
  name: string | null;
}
type Stored = { old?: unknown; new?: unknown } | { added: Named[]; removed: Named[] } | { changed: true };
interface Row {
  id: string;
  at: Date;
  actor_kind: string;
  actor_id: string | null;
  actor_name: string | null;
  action: string;
  object_type: string;
  object_id: string;
  object_name: string | null;
  changes: Record<string, Stored>;
}
/** `old`, `new` алга, `added` ч алга — утгыг нь хадгалдаггүй талбар (утас, түлхүүр). */
export interface AuditChange {
  field: string;
  old?: unknown;
  new?: unknown;
  added?: Named[];
  removed?: Named[];
  added_count?: number;
  removed_count?: number;
}
export interface AuditEntry {
  id: string;
  at: string;
  actor: { kind: string; id: string | null; name: string | null };
  action: string;
  object: { type: string; id: string; name: string | null };
  changes: AuditChange[];
}

@Controller('v1/audit-log')
export class AuditController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
  ): Promise<{ data: AuditEntry[]; next_cursor: string | null; timezone: string }> {
    manage(p);
    const q = parse(ListQuery, query);
    const types = AUDIT_OBJECTS.filter((t) => {
      const need = OBJECTS[t];
      return (need === null || p.permissions.includes(need)) && (q.object_type === undefined || q.object_type === t);
    });
    const like = q.q === undefined ? null : `%${q.q.replace(/[\\%_]/g, '\\$&')}%`;
    const [rows, zone] = await this.db.withTenant(p.tenantId, async (tx) => [
      await tx.query<Row>(LIST_SQL, [p.tenantId, types, q.after ?? null, q.from ?? null, q.to ?? null, q.object_id ?? null,
        q.action ?? null, q.actor_kind ?? null, q.actor_id ?? null, like, q.limit + 1]),
      await tx.query<{ timezone: string }>(ZONE_SQL, [p.tenantId]),
    ]);
    const page = rows.slice(0, q.limit);
    return {
      data: page.map(view),
      next_cursor: rows.length > q.limit ? (page.at(-1)?.id ?? null) : null,
      timezone: zone[0]?.timezone ?? 'UTC',
    };
  }
}

const view = (r: Row): AuditEntry => ({
  id: r.id,
  at: r.at.toISOString(),
  actor: { kind: r.actor_kind, id: r.actor_id, name: r.actor_name },
  action: r.action,
  object: { type: r.object_type, id: r.object_id, name: r.object_name },
  changes: Object.entries(r.changes).map(([field, c]) => {
    if ('added' in c) {
      return {
        field,
        added: c.added.slice(0, MAX_NAMES),
        removed: c.removed.slice(0, MAX_NAMES),
        added_count: c.added.length,
        removed_count: c.removed.length,
      };
    }
    return 'changed' in c ? { field } : { field, ...c };
  }),
});
