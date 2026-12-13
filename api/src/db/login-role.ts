import type { Pool } from 'pg';

// Апп эхлэхэд login role-ийг шалгана (security-auditor №1). withTenant()-ийн гол баталгаа нь
// «RESET ROLE хийсэн ч эрхгүй» байх тул login нь:
//   * superuser биш, BYPASSRLS биш
//   * app role (gps_app)-ийн гишүүн (SET ROLE хийж чадна), гэхдээ түүний эрхийг өвлөөгүй (NOINHERIT)
//   * ямар ч хүснэгтийн эзэн биш (эзэн FORCE RLS-тэй ч policy-гүй үед бусад эрхтэй)
// Зөрвөл boot зогсоно. Seed (src/seed) нь эзэн role-оор ажилладаг тул үүнийг дууддаггүй.

interface LoginInfo {
  login: string;
  rolsuper: boolean;
  rolbypassrls: boolean;
  is_member: boolean;
  inherits: boolean;
  owned: number;
}

export async function assertSafeLoginRole(pool: Pool, appRole: string): Promise<void> {
  const { rows } = await pool.query<LoginInfo>(
    `SELECT r.rolname AS login, r.rolsuper, r.rolbypassrls,
            pg_has_role(r.oid, $1, 'MEMBER') AS is_member,
            pg_has_role(r.oid, $1, 'USAGE') AS inherits,
            (SELECT count(*)::int FROM pg_class c
              WHERE c.relowner = r.oid AND c.relkind IN ('r', 'p', 'v', 'm')
                AND c.relnamespace NOT IN ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)) AS owned
       FROM pg_roles r WHERE r.rolname = session_user`,
    [appRole],
  );
  const info = rows[0];
  if (!info) throw new Error('Login role олдсонгүй');
  const problems: string[] = [];
  if (info.rolsuper) problems.push('superuser');
  if (info.rolbypassrls) problems.push('BYPASSRLS');
  if (info.owned > 0) problems.push(`${String(info.owned)} хүснэгтийн эзэн`);
  if (!info.is_member) problems.push(`${appRole}-ийн гишүүн биш`);
  if (info.inherits && !info.rolsuper) problems.push(`${appRole}-ийн эрхийг өвлөсөн (NOINHERIT болгоно уу)`);
  if (problems.length > 0) {
    throw new Error(
      `Санд холбогдох login '${info.login}' аюултай: ${problems.join(', ')}. ` +
        'Апп нь NOINHERIT, superuser биш, gps_app-ийн гишүүн role-оор холбогдоно (api/CLAUDE.md).',
    );
  }
}
