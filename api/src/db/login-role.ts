import type { Pool } from 'pg';

// Апп эхлэхэд login болон app role-ийг шалгана (security-auditor №1, critical-reviewer №3, ADR-0008).
// withTenant()-ийн баталгаа нь «RESET ROLE хийсэн ч эрхгүй», «gps_app session-ий төлөвийг өөрчилж чадахгүй» тул:
//   login: superuser биш, BYPASSRLS биш, хүснэгтийн эзэн биш, TEMP эрхгүй; ЗӨВХӨН app role болон gps_session-ий
//          гишүүн; app role руу SET хийж чадна, эрхийг нь өвлөөгүй; set_config-ийг (gps_session-ээр) дуудаж чадна
//   app role (gps_app): superuser биш, BYPASSRLS биш, хүснэгтийн эзэн биш, set_config ба TEMP эрхгүй
// Зөрвөл boot зогсоно. Seed (src/seed) нь эзэн role-оор ажилладаг тул үүнийг дууддаггүй.

/** set_config-ийг дуудах ганц role (ADR-0008, db/postgres/bootstrap/session_lockdown.sql). */
export const SESSION_ROLE = 'gps_session';
const SET_CONFIG = 'pg_catalog.set_config(text, text, boolean)';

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
  login_temp: boolean;
  login_set_config: boolean;
  app_temp: boolean;
  app_set_config: boolean;
  session_ok: boolean;
  session_set: boolean;
  app_plpgsql: boolean;
  app_schemas: string | null;
}

// gps_app-д USAGE байж болох schema; бусад (topology, tiger гэх мэт extension-ий) — PUBLIC функц, динамик SQL.
const APP_SCHEMAS = `'pg_catalog', 'information_schema', 'public', 'app'`;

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
            -- NOT IN (гишүүн байж болох role-ууд): аль нэг нь байхгүй ч NULL болж тоо 0-д унахгүй.
            (SELECT count(*)::int FROM pg_catalog.pg_auth_members m
              WHERE m.member = l.oid
                AND m.roleid NOT IN (SELECT r.oid FROM pg_catalog.pg_roles r WHERE r.rolname IN ($1, '${SESSION_ROLE}'))
            ) AS other_memberships,
            EXISTS (SELECT FROM pg_catalog.pg_roles s
                     WHERE s.rolname = '${SESSION_ROLE}' AND NOT s.rolcanlogin AND NOT s.rolsuper AND NOT s.rolbypassrls
                       AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members sm WHERE sm.member = s.oid)
                       -- set_config-оос өөр эрхгүй: объект эзэмшихгүй, хүснэгтийн grant-гүй.
                       AND NOT EXISTS (SELECT FROM pg_catalog.pg_class c WHERE c.relowner = s.oid)
                       AND NOT EXISTS (SELECT FROM pg_catalog.pg_class c, aclexplode(c.relacl) x WHERE x.grantee = s.oid)
            ) AS session_ok,
            a.oid IS NOT NULL AND has_language_privilege(a.oid, 'plpgsql', 'USAGE') AS app_plpgsql,
            (SELECT string_agg(n.nspname, ', ') FROM pg_catalog.pg_namespace n
              WHERE a.oid IS NOT NULL AND n.nspname NOT IN (${APP_SCHEMAS}) AND n.nspname !~ '^pg_'
                AND has_schema_privilege(a.oid, n.oid, 'USAGE')) AS app_schemas,
            EXISTS (SELECT FROM pg_catalog.pg_roles s
                     WHERE s.rolname = '${SESSION_ROLE}' AND pg_has_role(l.oid, s.oid, 'SET')) AS session_set,
            has_database_privilege(l.oid, current_database(), 'TEMP') AS login_temp,
            has_function_privilege(l.oid, '${SET_CONFIG}', 'EXECUTE') AS login_set_config,
            a.oid IS NOT NULL AND has_database_privilege(a.oid, current_database(), 'TEMP') AS app_temp,
            a.oid IS NOT NULL AND has_function_privilege(a.oid, '${SET_CONFIG}', 'EXECUTE') AS app_set_config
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
    if (r.app_set_config) problems.push(`${appRole} set_config дуудах эрхтэй (ADR-0008 bootstrap)`);
    if (r.app_temp) problems.push(`${appRole} TEMP эрхтэй (ADR-0008 bootstrap)`);
    if (r.app_plpgsql) problems.push(`${appRole} plpgsql USAGE эрхтэй — DO ажиллуулна (ADR-0008 bootstrap)`);
    if (r.app_schemas) problems.push(`${appRole} schema-д хандана: ${r.app_schemas} (ADR-0008 bootstrap)`);
  }
  if (r.other_memberships > 0) problems.push(`login ${String(r.other_memberships)} өөр role-ийн гишүүн`);
  if (r.login_temp && !r.rolsuper) problems.push('login TEMP эрхтэй (ADR-0008 bootstrap)');
  if (!r.login_set_config) problems.push(`login set_config дуудаж чадахгүй (${SESSION_ROLE}-ийг INHERIT TRUE-ээр өгнө үү)`);
  if (!r.session_ok) {
    problems.push(`${SESSION_ROLE} алга эсвэл LOGIN/SUPERUSER/BYPASSRLS/өөр role-ийн гишүүн/объект эзэмшдэг (ADR-0008)`);
  }
  if (r.session_set && !r.rolsuper) problems.push(`login ${SESSION_ROLE} руу SET ROLE хийж чадна (SET FALSE болгоно уу)`);
  if (problems.length > 0) {
    throw new Error(
      `Санд холбогдох login '${r.login}' аюултай: ${problems.join(', ')}. ` +
        'Апп нь NOINHERIT, superuser биш, зөвхөн gps_app (INHERIT FALSE, SET TRUE) ба gps_session ' +
        '(INHERIT TRUE, SET FALSE)-ий гишүүн role-оор холбогдоно (ADR-0008, api/CLAUDE.md).',
    );
  }
}
