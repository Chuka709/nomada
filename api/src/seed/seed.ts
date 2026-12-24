import type { Pool } from 'pg';
import { withTenant, type TenantTx, type WithTenantOptions } from '../db/with-tenant';
import { buildSeed, type TenantSeed } from './data';

export interface SeedSummary {
  tenantId: string;
  name: string;
  groups: number;
  units: number;
  devices: number;
  geofences: number;
  users: number;
}

// Tenant-ийн мөрийг эзэн (migration role)-ээр оруулна: gps_app-д tenants-д бичих эрх байхгүй, платформын
// админы role хараахан алга (db/README «Хараахан хийгдээгүй»). Бусад бүх мөрийг withTenant()-аар — RLS-ийн
// WITH CHECK дор — оруулна, тиймээс seed өөрөө tenant тусгаарлалтыг давхар шалгана.
// Бүх INSERT нь ON CONFLICT DO NOTHING, ID тогтмол → дахин ажиллуулахад юу ч өөрчлөгдөхгүй (outbox-ийн
// unit.groups мөрөөс бусад — доор).
export async function runSeed(ownerPool: Pool, options: WithTenantOptions): Promise<SeedSummary[]> {
  const seed = buildSeed();
  const summaries: SeedSummary[] = [];
  for (const t of seed) {
    await ownerPool.query(
      `INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO NOTHING`,
      [t.tenant.id, t.tenant.name, t.tenant.unitLimit, t.tenant.timezone],
    );
    summaries.push(await withTenant(ownerPool, t.tenant.id, (tx) => seedTenant(tx, t), options));
  }
  await seedStaff(ownerPool);
  await seedPrices(ownerPool);
  await seedSeller(ownerPool);
  return summaries;
}

// Платформын demo ажилтан (ADR-0016): infra/local/keycloak/nomada-staff-realm.json-ийн хэрэглэгчид. Админ API-д
// бичих функц хараахан алга тул эзнээр оруулна. Production-д ажилтныг super_admin нэмнэ (аудиттай).
export const DEMO_STAFF = [
  {
    id: '019b8a10-5c00-7000-8000-00000000b001',
    idpSubject: '019b8a10-5c00-7000-8000-00000000a001',
    email: 'support@staff.local',
    displayName: 'Демо дэмжлэг',
    role: 'support',
  },
  {
    id: '019b8a10-5c00-7000-8000-00000000b002',
    idpSubject: '019b8a10-5c00-7000-8000-00000000a002',
    email: 'admin@staff.local',
    displayName: 'Демо супер админ',
    role: 'super_admin',
  },
] as const;

async function seedStaff(ownerPool: Pool): Promise<void> {
  await ownerPool.query(
    `INSERT INTO platform.staff (id, idp_subject, email, display_name, role)
     SELECT * FROM unnest($1::uuid[], $2::text[], $3::text[], $4::text[], $5::platform.staff_role[])
     ON CONFLICT (id) DO NOTHING`,
    [
      DEMO_STAFF.map((s) => s.id),
      DEMO_STAFF.map((s) => s.idpSubject),
      DEMO_STAFF.map((s) => s.email),
      DEMO_STAFF.map((s) => s.displayName),
      DEMO_STAFF.map((s) => s.role),
    ],
  );
}

/** ТУРШИЛТЫН үнэ (₮, НӨАТ-гүй), бодит биш: жинхэнийг админ вэбээс санхүү оруулна (ADR-0024). */
export const DEMO_PRICES = [
  { item: 'unit', basis: 'unit', amount: 20_000 },
  { item: 'alerts', basis: 'unit', amount: 2_000 },
  { item: 'reports', basis: 'unit', amount: 2_000 },
  { item: 'delivery', basis: 'unit', amount: 5_000 },
  { item: 'commands', basis: 'unit', amount: 1_000 },
  { item: 'integration', basis: 'tenant', amount: 100_000 },
] as const;

/** ТУРШИЛТЫН нэхэмжлэгч: жинхэнийг админ вэбээс санхүү оруулна. */
async function seedSeller(ownerPool: Pool): Promise<void> {
  await ownerPool.query(
    `INSERT INTO app.billing_seller (name, register_no, address, phone, email, bank_name, bank_account, vat_payer)
     VALUES ('ТУРШИЛТ Нэхэмжлэгч ХХК', '0000000', 'Улаанбаатар хот', '7000-0000', 'finance@staff.local', 'Туршилтын банк', '0000000000', true)
     ON CONFLICT DO NOTHING`,
  );
}

async function seedPrices(ownerPool: Pool): Promise<void> {
  await ownerPool.query(
    `INSERT INTO app.price_list (item, effective_from, basis, amount)
     SELECT i, '2026-12-01', b, a FROM unnest($1::text[], $2::text[], $3::numeric[]) x (i, b, a)
     ON CONFLICT DO NOTHING`,
    [DEMO_PRICES.map((p) => p.item), DEMO_PRICES.map((p) => p.basis), DEMO_PRICES.map((p) => p.amount)],
  );
}

async function seedTenant(tx: TenantTx, t: TenantSeed): Promise<SeedSummary> {
  const { groups, units, members, devices, geofences, roles, users } = t;
  await tx.query(
    `INSERT INTO unit_groups (id, tenant_id, parent_id, external_id, name)
     SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[], $5::text[])
     ON CONFLICT DO NOTHING`,
    [groups.map((g) => g.id), groups.map((g) => g.tenantId), groups.map((g) => g.parentId),
     groups.map((g) => g.externalId), groups.map((g) => g.name)],
  );
  await tx.query(
    `INSERT INTO units (id, tenant_id, external_id, name, plate_number, vin, type, status)
     SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::text[], $8::text[])
     ON CONFLICT DO NOTHING`,
    [units.map((u) => u.id), units.map((u) => u.tenantId), units.map((u) => u.externalId), units.map((u) => u.name),
     units.map((u) => u.plateNumber), units.map((u) => u.vin), units.map((u) => u.type), units.map((u) => u.status)],
  );
  await tx.query(
    `INSERT INTO unit_group_members (tenant_id, group_id, unit_id)
     SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[])
     ON CONFLICT DO NOTHING`,
    [members.map((m) => m.tenantId), members.map((m) => m.groupId), members.map((m) => m.unitId)],
  );
  await tx.query(
    `INSERT INTO devices (id, tenant_id, unit_id, device_identifier, protocol, model, sim_phone, installed_at, model_id)
     SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[], $4::text[], $5::text[], $6::text[], $7::text[], $8::timestamptz[],
                          $9::text[])
     ON CONFLICT DO NOTHING`,
    [devices.map((d) => d.id), devices.map((d) => d.tenantId), devices.map((d) => d.unitId),
     devices.map((d) => d.deviceIdentifier), devices.map((d) => d.protocol), devices.map((d) => d.model),
     devices.map((d) => d.simPhone), devices.map((d) => d.installedAt), devices.map((d) => d.modelId)],
  );
  await tx.query(
    `INSERT INTO geofences (id, tenant_id, external_id, name, kind, geometry, radius_m, width_m, color)
     SELECT g.id, g.tenant_id, g.external_id, g.name, g.kind, ST_GeomFromGeoJSON(g.geojson), g.radius_m, g.width_m, g.color
       FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[],
                   $7::float8[], $8::float8[], $9::text[])
            AS g (id, tenant_id, external_id, name, kind, geojson, radius_m, width_m, color)
     ON CONFLICT DO NOTHING`,
    [geofences.map((g) => g.id), geofences.map((g) => g.tenantId), geofences.map((g) => g.externalId),
     geofences.map((g) => g.name), geofences.map((g) => g.kind), geofences.map((g) => g.geometry),
     geofences.map((g) => g.radiusM), geofences.map((g) => g.widthM), geofences.map((g) => g.color)],
  );

  await tx.query(
    `INSERT INTO roles (id, tenant_id, builtin, name)
     SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[])
     ON CONFLICT DO NOTHING`,
    [roles.map((r) => r.id), roles.map((r) => r.tenantId), roles.map((r) => r.builtin), roles.map((r) => r.name)],
  );
  const perms = roles.flatMap((r) => r.permissions.map((p) => ({ tenantId: r.tenantId, roleId: r.id, p })));
  // Анхны үүргийн эрх кодоос (builtin-roles.ts) хасагдсан бол сангаас ч хасна — seed хийсэн сан кодтой нийцнэ.
  await tx.query(
    `DELETE FROM role_permissions rp
      WHERE rp.tenant_id = $1 AND rp.role_id = ANY($2::uuid[])
        AND NOT EXISTS (SELECT 1 FROM unnest($3::uuid[], $4::text[]) AS k (role_id, permission)
                         WHERE k.role_id = rp.role_id AND k.permission = rp.permission)`,
    [t.tenant.id, roles.map((r) => r.id), perms.map((x) => x.roleId), perms.map((x) => x.p)],
  );
  await tx.query(
    `INSERT INTO role_permissions (tenant_id, role_id, permission)
     SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[])
     ON CONFLICT DO NOTHING`,
    [perms.map((x) => x.tenantId), perms.map((x) => x.roleId), perms.map((x) => x.p)],
  );
  // ON CONFLICT (id): өөр ID-тай ижил и-мэйл → тодорхой алдаа (23505); чимээгүй алгасаад дараа нь FK-ээр унахгүй.
  await tx.query(
    `INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id, unit_access)
     SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::uuid[], $7::text[])
     ON CONFLICT (id) DO NOTHING`,
    [users.map((u) => u.id), users.map((u) => u.tenantId), users.map((u) => u.idpSubject),
     users.map((u) => u.email), users.map((u) => u.displayName), users.map((u) => u.roleId),
     users.map((u) => u.unitAccess)],
  );
  const grants = users.flatMap((u) => u.groupIds.map((g) => ({ tenantId: u.tenantId, userId: u.id, g })));
  await tx.query(
    `INSERT INTO user_unit_groups (tenant_id, user_id, group_id)
     SELECT * FROM unnest($1::uuid[], $2::uuid[], $3::uuid[])
     ON CONFLICT DO NOTHING`,
    [grants.map((x) => x.tenantId), grants.map((x) => x.userId), grants.map((x) => x.g)],
  );

  // Бүлгийн гишүүнчлэлийг outbox → unit.groups руу дахин бичнэ (ADR-0011). Шинэ гишүүнчлэлийг trigger өөрөө
  // бичдэг; энэ нь migration-аас өмнө seed хийсэн сан, алдсан topic-ийг нөхнө. Давтан бичих нь compacted topic-д
  // хор хөнөөлгүй (сүүлийнх нь үлдэнэ).
  await tx.query('SELECT app.resync_unit_groups()');
  // Төхөөрөмжийн бүртгэлийг мөн адил outbox → device.registry руу (M08, 20261216000100).
  await tx.query('SELECT app.resync_device_registry()');
  // Геозон, анхааруулгын дүрмийг alert.rules, geofences руу (M02, ADR-0019).
  await tx.query('SELECT app.resync_alert_rules()');
  // Мэдрэгчийн тохиргоог unit.sensors руу (M05, ADR-0025).
  await tx.query('SELECT app.resync_unit_sensors()');

  // Тоолол: RLS-ийн дор, tenant_id шүүлтүүртэй (docs/15).
  const [row] = await tx.query<{ groups: number; units: number; devices: number; geofences: number; users: number }>(
    `SELECT (SELECT count(*) FROM unit_groups WHERE tenant_id = $1)::int AS groups,
            (SELECT count(*) FROM units       WHERE tenant_id = $1)::int AS units,
            (SELECT count(*) FROM devices     WHERE tenant_id = $1 AND removed_at IS NULL)::int AS devices,
            (SELECT count(*) FROM geofences   WHERE tenant_id = $1)::int AS geofences,
            (SELECT count(*) FROM users       WHERE tenant_id = $1)::int AS users`,
    [t.tenant.id],
  );
  if (!row) throw new Error('seed: тоолол хоосон');
  return { tenantId: t.tenant.id, name: t.tenant.name, ...row };
}
