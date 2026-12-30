// Жагсаалтын мөр бүрд асуулга явуулахгүй (docs/15). GET бүрийг helpers/repeated-queries.ts өөрөө шалгадаг; бусад тестэд ганц
// мөртэй үлддэг жагсаалтуудыг энд гурван мөртэй дуудна.
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createPool } from '../../src/db/pool';
import { withTenant } from '../../src/db/with-tenant';
import { startApp, type TestApp, type TestUser } from './helpers/app';
import { statementsOf, withoutRepeats } from './helpers/repeated-queries';

const T = 'e7000000-0000-7000-8000-00000000e901';
const UNIT = 'e7000000-0000-7000-8000-00000000e902';
const PLACE = 'e7000000-0000-7000-8000-00000000e903';
const boss: TestUser = { tenantId: T, idpSubject: 'repeat-boss' };
const THREE = 'generate_series(1, 3) n';

let owner: Pool;
let app: TestApp;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  const q = (sql: string): Promise<unknown> => owner.query(sql.replaceAll(':t', `'${T}'::uuid`));
  await q(`INSERT INTO tenants (id, name, unit_limit) VALUES (:t, 'Давталт тест', 10)`);
  await q(`INSERT INTO roles (tenant_id, name) VALUES (:t, 'Бүх эрх')`);
  await q(`INSERT INTO role_permissions (tenant_id, role_id, permission)
    SELECT :t, r.id, p FROM roles r, (SELECT (regexp_matches(pg_get_constraintdef(oid), '''([a-z_.]+)''', 'g'))[1] AS p
      FROM pg_constraint WHERE conname = 'permission_known') x WHERE r.tenant_id = :t`);
  await q(`INSERT INTO users (tenant_id, idp_subject, email, display_name, role_id, unit_access)
    SELECT :t, 'repeat-boss', 'boss@repeat.test', 'Х', id, 'all' FROM roles WHERE tenant_id = :t`);
  await q(`INSERT INTO units (id, tenant_id, name) VALUES ('${UNIT}', :t, 'Давталт 1')`);
  await q(`INSERT INTO places (id, tenant_id, name, location) VALUES ('${PLACE}', :t, 'Цэг', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326))`);
  await q(`INSERT INTO devices (tenant_id, unit_id, device_identifier) VALUES (:t, '${UNIT}', '990000000000901')`);

  await q(`INSERT INTO geofence_groups (tenant_id, name) SELECT :t, 'Б' || n FROM ${THREE}`);
  await q(`INSERT INTO unit_field_defs (tenant_id, key, label, type) SELECT :t, 'k' || n, 'Талбар ' || n, 'text' FROM ${THREE}`);
  await q(`INSERT INTO unit_templates (tenant_id, name, content) SELECT :t, 'З' || n, '{}' FROM ${THREE}`);
  await q(`INSERT INTO report_templates (tenant_id, name, period, tables, scope) SELECT :t, 'Т' || n, 'yesterday', '{trips}', '{}' FROM ${THREE}`);
  await q(`INSERT INTO webhooks (tenant_id, name, url, secret_encrypted) SELECT :t, 'W' || n, 'https://hook.example/' || n, decode(repeat('00', 40), 'hex') FROM ${THREE}`);
  await q(`INSERT INTO unit_photos (tenant_id, unit_id, content_type, size_bytes) SELECT :t, '${UNIT}', 'image/png', 1 FROM ${THREE}`);
  await q(`INSERT INTO place_photos (tenant_id, place_id, content_type, size_bytes) SELECT :t, '${PLACE}', 'image/png', 1 FROM ${THREE}`);
  const byBoss = `FROM ${THREE}, users u WHERE u.tenant_id = :t`;
  await q(`INSERT INTO support_tickets (tenant_id, id, created_by, subject, category, waiting_since) SELECT :t, gen_random_uuid(), u.id, 'Асуулт ' || n, 'question', now() ${byBoss}`);
  await q(`INSERT INTO login_events (tenant_id, id, user_id, at, session_id) SELECT :t, gen_random_uuid(), u.id, now(), 's' || n ${byBoss}`);
  await q(`INSERT INTO device_commands (tenant_id, unit_id, device_id, device_identifier, protocol, command, type, text, created_by, expires_at)
    SELECT :t, d.unit_id, d.id, d.device_identifier, 'teltonika', 'position', 'custom', 'getgps', u.id, now() + interval '1 hour'
      FROM ${THREE}, users u, devices d WHERE u.tenant_id = :t AND d.tenant_id = :t`);
  app = await startApp({ WEBHOOK_SECRET_KEY: Buffer.alloc(32, 7).toString('base64') });
}, 60_000);

afterAll(async () => {
  await app.close();
  await owner.end();
});

describe('жагсаалтын мөр бүрд асуулга явахгүй', () => {
  it.each([
    'geofence-groups', 'unit-fields', 'unit-templates', 'reports/templates', 'webhooks', 'support/tickets', 'login-events',
    `units/${UNIT}/photos`, `places/${PLACE}/photos`, `units/${UNIT}/commands`,
  ])('GET /v1/%s — гурван мөр', async (path) => {
    const res = await app.get(`/v1/${path}`, boss);
    expect(res.statusCode).toBe(200);
    const body = res.json() as unknown[] | Record<string, unknown>;
    const rows = Array.isArray(body) ? body : Object.values(body).find((v) => Array.isArray(v));
    expect(rows).toHaveLength(3);
  });

  it('хамгаалалт өөрөө: асуулгыг хардаг, давталтыг барьдаг, transaction-ий командыг тоохгүй', async () => {
    const opts = { appRole: 'gps_app', statementTimeoutMs: 5_000, lockTimeoutMs: 5_000, idleInTxTimeoutMs: 5_000 };
    const pool = createPool({ connectionString: inject('appUrl'), max: 1, connectTimeoutMs: 10_000, applicationName: 't' });
    const one = 'SELECT id FROM units WHERE tenant_id = $1 LIMIT 1';
    const read = (times: number) => async (): Promise<void> => {
      for (let i = 0; i < times; i++) await withTenant(pool, T, (tx) => tx.query(one, [T]), opts);
    };
    try {
      expect(await statementsOf(read(2))).toEqual([one]);
      await withoutRepeats(() => 'GET /x', read(1));
      await expect(withoutRepeats(() => 'GET /x', read(3))).rejects.toThrow('3 удаа: SELECT id FROM units');
    } finally {
      await pool.end();
    }
  });
});
