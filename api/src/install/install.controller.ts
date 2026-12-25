import { Body, ConflictException, Controller, Get, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import { NO_TENANT } from '../auth/auth.guard';
import { CurrentInstaller, ForInstaller, type Installer } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { parse } from '../drivers/shared';
import { gone, inviteOf, Token } from './shared';

// OpenAPI `getInstallerProfile`, `giveInstallerConsent`, `listInstallerJobs`, `acceptInstallationJob` (ADR-0023 §2–3).
// Байгууллагыг token-оос биш `app.installer_jobs`-оос авна; дэлгэрэнгүйг тухайн байгууллагын withTenant()-ээр.

/** Танилцуулгын эх бичвэр (`mobile/src/install/consent.ts`) өөрчлөгдвөл нэмнэ: бүгд дахин зөвшөөрнө. */
export const INSTALLER_CONSENT_VERSION = '2026-12-25';

const JOBS_SQL = 'SELECT tenant_id::text AS tenant_id, job_id::text AS job_id FROM app.installer_jobs($1::uuid)';
const ACCEPT_SQL = 'SELECT app.accept_installation($1, $2::uuid) AS result';
const CONSENT_SQL = 'SELECT app.installer_consent($1::uuid, $2)';
const DETAIL_SQL = `SELECT j.id::text AS id, t.name AS organization, t.timezone, j.note, j.new_unit_limit, j.expires_at,
         (SELECT count(*)::int FROM installation_job_units a WHERE a.tenant_id = j.tenant_id AND a.job_id = j.id AND a.added) AS added_units,
         coalesce((SELECT json_agg(json_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number, 'type', u.type,
                    'has_device', EXISTS (SELECT 1 FROM devices d
                       WHERE d.tenant_id = u.tenant_id AND d.unit_id = u.id AND d.removed_at IS NULL),
                    'state', CASE WHEN ju.finished_at IS NOT NULL THEN 'finished' WHEN EXISTS (SELECT 1 FROM devices d
                       JOIN installation_devices w ON w.tenant_id = d.tenant_id AND w.device_id = d.id AND w.job_id = ju.job_id
                      WHERE d.tenant_id = u.tenant_id AND d.unit_id = u.id AND d.removed_at IS NULL) THEN 'installed' ELSE 'todo' END)
                  ORDER BY u.name, u.id)
            FROM installation_job_units ju JOIN units u ON u.tenant_id = ju.tenant_id AND u.id = ju.unit_id
           WHERE ju.tenant_id = j.tenant_id AND ju.job_id = j.id AND u.status <> 'deleted'), '[]') AS units
    FROM installation_jobs j JOIN tenants t ON t.id = j.tenant_id
   WHERE j.tenant_id = $1 AND j.id = ANY($2::uuid[]) AND j.installer_id = $3::uuid
     AND j.status = 'open' AND j.expires_at > now()`;

const ConsentBody = z.strictObject({
  version: z.literal(INSTALLER_CONSENT_VERSION, { error: 'version: танилцуулга шинэчлэгдсэн. Аппаа дахин нээнэ үү' }),
});
const AcceptBody = z.strictObject({ token: Token });

interface Row {
  id: string;
  organization: string;
  timezone: string;
  note: string | null;
  new_unit_limit: number;
  /** `new_unit_limit`-ээс ашигласан нь. */
  added_units: number;
  expires_at: Date;
  units: { id: string; name: string; plate_number: string | null; type: string; has_device: boolean; state: 'todo' | 'installed' | 'finished' }[];
}
export interface InstallerJobView extends Omit<Row, 'expires_at'> {
  expires_at: string;
}
export interface InstallerProfile {
  login: string;
  consent: { version: string; accepted_at: string | null };
}

@Controller('v1/install')
@ForInstaller()
export class InstallController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get('profile')
  @Header('Cache-Control', 'no-store')
  profile(@CurrentInstaller() me: Installer): InstallerProfile {
    const accepted = me.consentVersion === INSTALLER_CONSENT_VERSION ? (me.consentAt?.toISOString() ?? null) : null;
    return { login: me.login, consent: { version: INSTALLER_CONSENT_VERSION, accepted_at: accepted } };
  }

  @Post('consent')
  @HttpCode(204)
  async consent(@CurrentInstaller() me: Installer, @Body() body: unknown): Promise<void> {
    const b = parse(ConsentBody, body);
    await this.db.withTenant(NO_TENANT, (tx) => tx.query(CONSENT_SQL, [me.id, b.version]));
  }

  @Get('jobs')
  @Header('Cache-Control', 'no-store')
  async jobs(@CurrentInstaller() me: Installer): Promise<{ data: InstallerJobView[] }> {
    const open = await this.db.withTenant(NO_TENANT, (tx) =>
      tx.query<{ tenant_id: string; job_id: string }>(JOBS_SQL, [me.id]),
    );
    const byTenant = new Map<string, string[]>();
    for (const o of open) byTenant.set(o.tenant_id, [...(byTenant.get(o.tenant_id) ?? []), o.job_id]);
    const data: InstallerJobView[] = [];
    // Дараалан: нэг хүн цөөн байгууллагад ажиллана, холболтын санг эзлэхгүй.
    for (const [tenantId, ids] of byTenant) {
      const rows = await this.db.withTenant(tenantId, (tx) => tx.query<Row>(DETAIL_SQL, [tenantId, ids, me.id]));
      data.push(...rows.map((r) => ({ ...r, expires_at: r.expires_at.toISOString() })));
    }
    data.sort((a, b) => a.expires_at.localeCompare(b.expires_at) || a.id.localeCompare(b.id));
    return { data };
  }

  @Post('jobs/accept')
  @HttpCode(204)
  async accept(@CurrentInstaller() me: Installer, @Body() body: unknown): Promise<void> {
    const { tenantId, hash } = inviteOf(parse(AcceptBody, body).token);
    const [r] = await this.db.withTenant(tenantId, (tx) => tx.query<{ result: string }>(ACCEPT_SQL, [hash, me.id]));
    if (r?.result === 'other_phone') {
      throw new ConflictException({
        statusCode: 409,
        error: 'Conflict',
        code: 'other_phone',
        message: 'Энэ ажлыг өөр утасны дугаарт өгсөн байна',
      });
    }
    if (r?.result !== 'ok') throw gone();
  }
}
