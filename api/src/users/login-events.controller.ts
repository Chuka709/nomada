import { Controller, Get, Header, Inject, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { parse } from '../drivers/shared';
import { manage } from './access';

// OpenAPI `listLoginEvents` (M09): ажилтан, жолооч хэзээ, хаанаас нэвтэрсэн, амжилтгүй оролдлого. Notify процесс Keycloak-оос
// хуулдаг (`app.record_login_events`), энд зөвхөн уншина.

const Time = z.iso.datetime({ offset: true, error: 'from, to: ISO 8601 цаг' });
const ListQuery = z
  .strictObject({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    // Мөчийн мс, үйл явдлын id.
    after: z.string().regex(/^\d{1,15}_[0-9a-f-]{36}$/, { error: 'after: буруу cursor' }).optional(),
    from: Time.optional(),
    to: Time.optional(),
    user_id: z.uuid({ error: 'user_id буруу' }).optional(),
    driver_id: z.uuid({ error: 'driver_id буруу' }).optional(),
    kind: z.enum(['staff', 'driver'], { error: 'kind: staff эсвэл driver' }).optional(),
    result: z.enum(['success', 'failure'], { error: 'result: success эсвэл failure' }).optional(),
  })
  .refine((q) => !q.from || !q.to || Date.parse(q.from) < Date.parse(q.to), { error: 'from нь to-оос өмнө байна' });

// $9: дуудагчид байхгүй эрхтэй ажилтныхыг харуулахгүй (төхөөрөмжийн жагсаалттай ижил дүрэм). Жолоочийнхыг — `drivers.view`-тэйд.
const LIST_SQL = `SELECT l.id::text AS id, l.at, l.user_id::text AS user_id, u.display_name, u.email, l.failure, l.browser, l.os, l.ip, d.id::text AS driver_id
  FROM login_events l JOIN users u ON u.tenant_id = l.tenant_id AND u.id = l.user_id
  LEFT JOIN drivers d ON d.tenant_id = u.tenant_id AND d.user_id = u.id
 WHERE l.tenant_id = $1
   AND ($2::timestamptz IS NULL OR (l.at, l.id) < ($2::timestamptz, $3::uuid))
   AND ($4::timestamptz IS NULL OR l.at >= $4::timestamptz) AND ($5::timestamptz IS NULL OR l.at < $5::timestamptz)
   AND ($6::uuid IS NULL OR l.user_id = $6::uuid) AND ($7::boolean IS NULL OR (l.failure IS NOT NULL) = $7::boolean)
   AND ($10::text IS NULL OR u.kind = $10) AND ($11::uuid IS NULL OR d.id = $11::uuid)
   AND CASE u.kind WHEN 'driver' THEN 'drivers.view' = ANY($9::text[])
       ELSE NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.tenant_id = u.tenant_id AND rp.role_id = u.role_id
                           AND rp.permission::text <> ALL($9::text[])) END
 ORDER BY l.at DESC, l.id DESC LIMIT $8`;

interface Row {
  id: string;
  at: Date;
  user_id: string;
  display_name: string;
  email: string | null;
  failure: 'credentials' | 'locked' | 'disabled' | 'other' | null;
  browser: string | null;
  os: string | null;
  ip: string | null;
  driver_id: string | null;
}
export interface LoginEventView {
  id: string;
  at: string;
  /** `driver_id` — жолооч бол. */
  user: { id: string; name: string; email: string | null; driver_id: string | null };
  /** `null` — амжилттай. */
  failure: Row['failure'];
  browser: string | null;
  os: string | null;
  ip: string | null;
}

@Controller('v1/login-events')
export class LoginEventsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: LoginEventView[]; next_cursor: string | null }> {
    manage(p);
    const q = parse(ListQuery, query);
    const [ms, id] = q.after?.split('_') ?? [];
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row>(LIST_SQL, [
        p.tenantId, ms === undefined ? null : new Date(Number(ms)), id ?? null, q.from ?? null, q.to ?? null, q.user_id ?? null,
        q.result === undefined ? null : q.result === 'failure', q.limit + 1, p.permissions, q.kind ?? null, q.driver_id ?? null,
      ]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return { data: page.map(view), next_cursor: rows.length > q.limit && last ? `${String(last.at.getTime())}_${last.id}` : null };
  }
}

const view = (r: Row): LoginEventView => ({
  id: r.id,
  at: r.at.toISOString(),
  user: { id: r.user_id, name: r.display_name, email: r.email, driver_id: r.driver_id },
  failure: r.failure,
  browser: r.browser,
  os: r.os,
  ip: r.ip,
});
