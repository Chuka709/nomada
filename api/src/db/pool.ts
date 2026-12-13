import { Pool } from 'pg';

export interface PoolConfig {
  connectionString: string;
  max: number;
  connectTimeoutMs: number;
  applicationName: string;
}

// PgBouncer transaction mode-д: startup `options` (search_path, role …) дамжихгүй тул тохиргоог
// withTenant() transaction бүрт тавина. node-postgres нэргүй prepared statement ашигладаг — аюулгүй.
export function createPool(cfg: PoolConfig): Pool {
  const pool = new Pool({
    connectionString: cfg.connectionString,
    max: cfg.max,
    connectionTimeoutMillis: cfg.connectTimeoutMs,
    idleTimeoutMillis: 30_000,
    application_name: cfg.applicationName,
  });
  // Сул холболтын алдаа (сервер тасалсан г.м.) процессыг унагахгүй; дараагийн connect дахин холбогдоно.
  pool.on('error', () => undefined);
  return pool;
}
