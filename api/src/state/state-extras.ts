// Төлөвт нэмэх PostgreSQL-ийн мэдээлэл: оноогдсон жолооч, байршлын хаяг.
import type { Principal } from '../auth/principal';
import type { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import type { UnitState } from './unit-state';

/** `address=true` үед нэг хуудсанд: хөдөөгийн цэгийн хаяг 2–3 мс, 1000 машинд хэдэн секунд болно (`/v1/addresses`-тэй ижил). */
export const MAX_ADDRESS_UNITS = 200;

const DRIVERS_SQL = `SELECT unit_id::text AS unit_id, driver_id::text AS driver_id FROM driver_assignments
   WHERE tenant_id = $1 AND unit_id = ANY($2::uuid[]) AND ended_at IS NULL`;
const ADDRESS_SQL = `SELECT app.address(x.lat, x.lon) AS address
    FROM unnest($1::float8[], $2::float8[]) WITH ORDINALITY x (lat, lon, n) ORDER BY x.n`;

/** Жолооч хувь хүний мэдээлэл: ажилтанд `drivers.view`, түлхүүрт `drivers:read`. */
const seesDrivers = (p: Principal): boolean =>
  p.apiKey ? p.apiKey.scopes.includes('drivers:read') : p.permissions.includes('drivers.view');

export type Drivers = ReadonlyMap<string, string> | null;

/** Машин → одоогийн жолооч. Эрхгүй бол `null`: «жолоочгүй» гэж андуурахгүйн тулд талбар нь огт гарахгүй. */
export async function loadDrivers(tx: TenantTx, p: Principal, unitIds: readonly string[]): Promise<Drivers> {
  if (!seesDrivers(p)) return null;
  if (unitIds.length === 0) return new Map();
  const rows = await tx.query<{ unit_id: string; driver_id: string }>(DRIVERS_SQL, [p.tenantId, unitIds]);
  return new Map(rows.map((r) => [r.unit_id, r.driver_id]));
}

export function withDriver<T extends UnitState>(state: T, drivers: Drivers): T {
  return drivers ? { ...state, driver_id: drivers.get(state.unit_id) ?? null } : state;
}

/** Байршилтай машин бүрийн хаяг; байршилгүй, хаяг олдоогүй бол `null`. */
export async function withAddresses<T extends UnitState>(db: DatabaseService, tenantId: string, states: readonly T[]): Promise<T[]> {
  const points = states.flatMap((s) => (s.position ? [s.position] : []));
  const rows =
    points.length === 0
      ? []
      : await db.withTenant(tenantId, (tx) =>
          tx.query<{ address: string | null }>(ADDRESS_SQL, [points.map((x) => x.lat), points.map((x) => x.lon)]),
        );
  const found = rows.values();
  return states.map((s) => ({ ...s, address: s.position ? (found.next().value?.address ?? null) : null }));
}
