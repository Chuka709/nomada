// Хэрэглэгч, үүрэг, unit ACL (docs/07): эрхийн каталог кодтой ижил, seed хэрэглэгчдийн харах unit нь
// ACL-тэй таарна, өөр tenant-ийн хэрэглэгчийн ID-аар юу ч гарахгүй. Апп-аар (PgBouncer, gps_api, RLS-ийн дор).
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { PERMISSIONS } from '../../src/access/builtin-roles';
import { createPool } from '../../src/db/pool';
import { withTenant } from '../../src/db/with-tenant';
import { buildSeed, type TenantSeed } from '../../src/seed/data';
import { runSeed } from '../../src/seed/seed';

const opts = { appRole: 'gps_app', statementTimeoutMs: 60_000, lockTimeoutMs: 10_000, idleInTxTimeoutMs: 60_000 };
const seed = buildSeed();

let owner: Pool;
let app: Pool;

beforeAll(async () => {
  owner = createPool({ connectionString: inject('ownerUrl'), max: 2, connectTimeoutMs: 10_000, applicationName: 't' });
  app = createPool({ connectionString: inject('appUrl'), max: 4, connectTimeoutMs: 10_000, applicationName: 't' });
  await runSeed(owner, opts); // давтан ажиллуулахад өөрчлөгдөхгүй
});

afterAll(async () => {
  await app.end();
  await owner.end();
});

const user = (t: TenantSeed, login: string) => {
  const u = t.users.find((x) => x.email.startsWith(`${login}@`));
  if (!u) throw new Error(`seed хэрэглэгч алга: ${login}`);
  return u;
};

/** Бүлэг ба түүний бүх дэд бүлгийн unit-ууд (устгаагүй) — seed-ийн өгөгдлөөс. */
function unitsUnder(t: TenantSeed, groupIds: readonly string[]): string[] {
  const all = new Set(groupIds);
  for (let grew = true; grew; ) {
    grew = false;
    for (const g of t.groups) {
      if (g.parentId && all.has(g.parentId) && !all.has(g.id)) {
        all.add(g.id);
        grew = true;
      }
    }
  }
  return [...new Set(t.members.filter((m) => all.has(m.groupId)).map((m) => m.unitId))].sort();
}

const visible = (tenantId: string, userId: string): Promise<string[]> =>
  withTenant(
    app,
    tenantId,
    async (tx) =>
      (await tx.query<{ id: string }>('SELECT unit_id::text AS id FROM app.visible_unit_ids($1) ORDER BY 1', [userId]))
        .map((r) => r.id),
    opts,
  );

describe('хэрэглэгч, үүрэг, unit ACL', () => {
  it('эрхийн каталог (PERMISSIONS) нь сангийн app.permission domain-тэй яг ижил', async () => {
    const { rows } = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE contypid = 'app.permission'::regtype`,
    );
    const values = [...(rows[0]?.def ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(values.sort()).toEqual([...PERMISSIONS].sort());
  });

  it('эзэн бүх unit-ийг, харагч зөвхөн эхний бүлэг ба дэд бүлгийнхийг харна', async () => {
    for (const t of seed) {
      const all = t.units.map((u) => u.id).sort();
      expect(await visible(t.tenant.id, user(t, 'owner').id)).toEqual(all);
      expect(await visible(t.tenant.id, user(t, 'dispatcher').id)).toEqual(all);
      const viewer = user(t, 'viewer');
      const expected = unitsUnder(t, viewer.groupIds);
      expect(expected.length).toBeGreaterThan(0);
      expect(expected.length).toBeLessThan(all.length);
      expect(await visible(t.tenant.id, viewer.id)).toEqual(expected);
    }
  });

  it('үүргийн эрх: эзэн users.manage-тэй, харагч үгүй', async () => {
    const t = seed[0];
    if (!t) throw new Error('seed хоосон');
    const can = (userId: string, p: string) =>
      withTenant(
        app,
        t.tenant.id,
        async (tx) =>
          (await tx.query<{ ok: boolean }>('SELECT app.has_permission($1, $2) AS ok', [userId, p]))[0]?.ok,
        opts,
      );
    expect(await can(user(t, 'owner').id, 'users.manage')).toBe(true);
    expect(await can(user(t, 'viewer').id, 'users.manage')).toBe(false);
    expect(await can(user(t, 'viewer').id, 'positions.view')).toBe(true);
  });

  it('seed дахин ажиллахад кодоос хасагдсан эрхийг анхны үүргээс хасна', async () => {
    const t = seed[0];
    const viewerRole = t?.roles.find((r) => r.builtin === 'viewer');
    if (!t || !viewerRole) throw new Error('seed хоосон');
    await owner.query(
      `INSERT INTO role_permissions (tenant_id, role_id, permission) VALUES ($1, $2, 'users.manage')`,
      [t.tenant.id, viewerRole.id],
    );
    await runSeed(owner, opts);
    const { rows } = await owner.query<{ p: string }>(
      'SELECT permission::text AS p FROM role_permissions WHERE tenant_id = $1 AND role_id = $2 ORDER BY 1',
      [t.tenant.id, viewerRole.id],
    );
    expect(rows.map((r) => r.p)).toEqual([...viewerRole.permissions].sort());
  });

  it('өөр tenant-ийн хэрэглэгчийн ID, sub-аар юу ч гарахгүй', async () => {
    const [a, b] = seed;
    if (!a || !b) throw new Error('seed хоосон');
    expect(await visible(a.tenant.id, user(b, 'owner').id)).toEqual([]);
    const found = await withTenant(
      app,
      a.tenant.id,
      (tx) => tx.query('SELECT id FROM users WHERE idp_subject = $1', [user(b, 'owner').idpSubject]),
      opts,
    );
    expect(found).toEqual([]);
  });
});
