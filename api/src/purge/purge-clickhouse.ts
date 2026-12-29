import type { PurgeIo, PurgeTable } from './run-purge';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** ClickHouse-ийн устгал. ClickHouseClient зөвхөн уншдаг тул тусдаа. */
export function purgeHistory(o: { url: string; database: string; user: string; password: string; timeoutMs: number }): PurgeIo['history'] {
  const run = async (sql: string): Promise<string> => {
    const url = new URL(o.url);
    url.searchParams.set('database', o.database);
    const res = await fetch(url, {
      method: 'POST',
      body: sql,
      headers: { 'X-ClickHouse-User': o.user, 'X-ClickHouse-Key': o.password },
      redirect: 'error',
      signal: AbortSignal.timeout(o.timeoutMs),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`ClickHouse HTTP ${String(res.status)}: ${text.slice(0, 200)}`);
    return text.trim();
  };
  // ALTER нь параметр хүлээж авдаггүй: утгыг хэлбэрээр нь шалгаж залгана.
  const id = (tenant: string): string => {
    if (!UUID.test(tenant)) throw new Error('tenant_id буруу');
    return tenant;
  };
  return {
    rows: async (table: PurgeTable, tenant) => Number(await run(`SELECT count() FROM ${table} WHERE tenant_id = toUUID('${id(tenant)}')`)),
    deleting: async (table, tenant) => {
      const reason = await run(
        `SELECT concat('x', max(latest_fail_reason)) FROM system.mutations
          WHERE database = '${o.database}' AND table = '${table}' AND NOT is_done AND command LIKE '%${id(tenant)}%' HAVING count() > 0`,
      );
      if (reason.length > 1) throw new Error(`mutation: ${reason.slice(1, 200)}`);
      return reason !== '';
    },
    delete: async (table, tenant) => {
      await run(`ALTER TABLE ${table} DELETE WHERE tenant_id = toUUID('${id(tenant)}') SETTINGS mutations_sync = 0`);
    },
  };
}
