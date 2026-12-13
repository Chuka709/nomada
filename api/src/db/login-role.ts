import type { Pool } from 'pg';

// Апп эхлэхэд login болон app role-ийг шалгана (security-auditor №1, critical-reviewer №3).
// withTenant()-ийн нэг баталгаа нь «RESET ROLE хийсэн ч эрхгүй» байх тул:
//   login: superuser биш, BYPASSRLS биш, хүснэгтийн эзэн биш; ЗӨВХӨН app role-ийн гишүүн;
//          түүнд SET хийж чадна (SET option), эрхийг нь өвлөөгүй (INHERIT FALSE / NOINHERIT)
//   app role (gps_app): superuser биш, BYPASSRLS биш, хүснэгтийн эзэн биш (эзэн нь RLS-ийг тойрно)
// Зөрвөл boot зогсоно. Seed (src/seed) нь эзэн role-оор ажилладаг тул үүнийг дууддаггүй.

interface RoleInfo {
  login: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  owned: number;
  app_exists: boolean;
  app_super: boolean;
  app_bypass: boolean;
  app_owned: number;
  is_member: boolean;
  can_set: boolean;
  inherits: boolean;
  other_memberships: number;
}

const OWNED = (role: string): string => `(SELECT count(*)::int FROM pg_catalog.pg_class c
      WHERE c.relowner = ${role}.oid AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace))`;

const LOGIN_SQL = `SELECT l.rolname AS login, l.rolsuper, l.rolbypassrls, ${OWNED('l')} AS owned,
            a.oid IS NOT NULL AS app_exists,
            coalesce(a.rolsuper, false) AS app_super, coalesce(a.rolbypassrls, false) AS app_bypass,
            coalesce(${OWNED('a')}, 0) AS app_owned,
            a.oid IS NOT NULL AND pg_has_role(l.oid, a.oid, 'MEMBER') AS is_member,
            a.oid IS NOT NULL AND pg_has_role(l.oid, a.oid, 'SET') AS can_set,
            a.oid IS NOT NULL AND pg_has_role(l.oid, a.oid, 'USAGE') AS inherits,
            (SELECT count(*)::int FROM pg_catalog.pg_auth_members m
              WHERE m.member = l.oid AND m.roleid IS DISTINCT FROM a.oid) AS other_memberships
       FROM pg_catalog.pg_roles l
       LEFT JOIN pg_catalog.pg_roles a ON a.rolname = $1
      WHERE l.rolname = session_user`;

export async function assertSafeLoginRole(pool: Pool, appRole: string): Promise<void> {
  const { rows } = await pool.query<RoleInfo>(LOGIN_SQL, [appRole]);
  const r = rows[0];
  if (!r) throw new Error('Login role олдсонгүй');
  const problems: string[] = [];
  if (r.rolsuper) problems.push('login superuser');
  if (r.rolbypassrls) problems.push('login BYPASSRLS');
  if (r.owned > 0) problems.push(`login ${String(r.owned)} хүснэгтийн эзэн`);
  if (!r.app_exists) {
    problems.push(`${appRole} role байхгүй`);
  } else {
    if (r.app_super) problems.push(`${appRole} superuser`);
    if (r.app_bypass) problems.push(`${appRole} BYPASSRLS`);
    if (r.app_owned > 0) problems.push(`${appRole} ${String(r.app_owned)} хүснэгтийн эзэн`);
    if (!r.is_member || !r.can_set) problems.push(`login ${appRole} руу SET ROLE хийж чадахгүй`);
    if (r.inherits && !r.rolsuper) problems.push(`login ${appRole}-ийн эрхийг өвлөсөн (INHERIT FALSE болгоно уу)`);
  }
  if (r.other_memberships > 0) problems.push(`login ${String(r.other_memberships)} өөр role-ийн гишүүн`);
  if (problems.length > 0) {
    throw new Error(
      `Санд холбогдох login '${r.login}' аюултай: ${problems.join(', ')}. ` +
        'Апп нь NOINHERIT, superuser биш, зөвхөн gps_app-ийн гишүүн role-оор холбогдоно (api/CLAUDE.md).',
    );
  }
}
