import type { Pool } from 'pg';

// Админ API эхлэхэд сангийн login-ийг шалгана (ADR-0016). Баталгаа: ажилтан, SQL injection, кодын алдаа ч
// `platform` функцуудын зөвшөөрснөөс хэтэрч чадахгүй. Тиймээс:
//   login: superuser биш, BYPASSRLS биш, объект эзэмшихгүй, TEMP эрхгүй, хүснэгтэд шууд grant-гүй,
//          ЗӨВХӨН платформын role-ийн (gps_platform) гишүүн — харилцагчийн gps_app/gps_session-ийн гишүүн биш.
//   gps_platform: superuser биш, BYPASSRLS биш, объект эзэмшихгүй, ямар ч хүснэгтийн grant-гүй.
// Зөрвөл boot зогсоно.

interface AdminRoleInfo {
  login: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  owned: number;
  table_grants: number;
  memberships: string[];
  login_temp: boolean;
  platform_exists: boolean;
  platform_super: boolean;
  platform_bypass: boolean;
  platform_owned: number;
  platform_table_grants: number;
}

const KINDS = `('r', 'p', 'v', 'm', 'f')`;

const SQL = `SELECT l.rolname AS login, l.rolsuper, l.rolbypassrls,
       (SELECT count(*)::int FROM pg_catalog.pg_class c WHERE c.relowner = l.oid AND c.relkind IN ${KINDS}
           AND c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)) AS owned,
       (SELECT count(*)::int FROM pg_catalog.pg_class c, aclexplode(c.relacl) x
         WHERE x.grantee = l.oid AND c.relkind IN ${KINDS}) AS table_grants,
       ARRAY(SELECT r.rolname::text FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid = m.roleid
              WHERE m.member = l.oid ORDER BY 1) AS memberships,
       has_database_privilege(l.oid, current_database(), 'TEMP') AS login_temp,
       p.oid IS NOT NULL AS platform_exists,
       coalesce(p.rolsuper, false) AS platform_super, coalesce(p.rolbypassrls, false) AS platform_bypass,
       (SELECT count(*)::int FROM pg_catalog.pg_class c WHERE c.relowner = p.oid) AS platform_owned,
       (SELECT count(*)::int FROM pg_catalog.pg_class c, aclexplode(c.relacl) x
         WHERE x.grantee = p.oid AND c.relkind IN ${KINDS}) AS platform_table_grants
  FROM pg_catalog.pg_roles l
  LEFT JOIN pg_catalog.pg_roles p ON p.rolname = $1
 WHERE l.rolname = session_user`;

export const assertSafeAdminLogin = (pool: Pool, platformRole: string): Promise<void> =>
  assertSafeFunctionLogin(pool, platformRole, 'Админ API');

/** Зөвхөн нэг role-ийн зөвшөөрсөн функцийг дуудах login (админ API, notify). */
export async function assertSafeFunctionLogin(pool: Pool, platformRole: string, app: string): Promise<void> {
  const { rows } = await pool.query<AdminRoleInfo>(SQL, [platformRole]);
  const r = rows[0];
  if (!r) throw new Error(`${app}: сангийн login олдсонгүй`);
  const problems: string[] = [];
  if (r.rolsuper) problems.push('login superuser');
  if (r.rolbypassrls) problems.push('login BYPASSRLS');
  if (r.owned > 0) problems.push(`login ${String(r.owned)} хүснэгтийн эзэн`);
  if (r.table_grants > 0) problems.push(`login-д ${String(r.table_grants)} хүснэгтийн шууд grant`);
  if (r.login_temp) problems.push('login TEMP эрхтэй (ADR-0008 bootstrap)');
  if (r.memberships.length !== 1 || r.memberships[0] !== platformRole) {
    problems.push(`login зөвхөн ${platformRole}-ийн гишүүн байх ёстой (одоо: ${r.memberships.join(', ') || '∅'})`);
  }
  if (!r.platform_exists) {
    problems.push(`${platformRole} role байхгүй`);
  } else {
    if (r.platform_super) problems.push(`${platformRole} superuser`);
    if (r.platform_bypass) problems.push(`${platformRole} BYPASSRLS`);
    if (r.platform_owned > 0) problems.push(`${platformRole} ${String(r.platform_owned)} объектын эзэн`);
    if (r.platform_table_grants > 0) {
      problems.push(`${platformRole}-д ${String(r.platform_table_grants)} хүснэгтийн grant (зөвхөн функц дуудна)`);
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `${app}-ийн login '${r.login}' аюултай: ${problems.join(', ')}. ` +
        `Зөвхөн ${platformRole}-ийн (INHERIT) гишүүн, superuser/BYPASSRLS биш role-оор холбогдоно (ADR-0016, ADR-0019).`,
    );
  }
}
