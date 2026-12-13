import { Logger } from '@nestjs/common';
import { Pool } from 'pg';

export interface PoolConfig {
  connectionString: string;
  max: number;
  connectTimeoutMs: number;
  applicationName: string;
}

const logger = new Logger('Database');

// PgBouncer transaction mode-д: startup `options` (search_path, role …) дамжихгүй тул тохиргоог
// withTenant() transaction бүрт тавина. withTenant нь extended protocol-оор (нэргүй prepared statement) асууна.
export function createPool(cfg: PoolConfig): Pool {
  const pool = new Pool({
    connectionString: cfg.connectionString,
    max: cfg.max,
    connectionTimeoutMillis: cfg.connectTimeoutMs,
    idleTimeoutMillis: 30_000,
    application_name: cfg.applicationName,
  });
  // Сул холболтын алдаа (сервер тасалсан г.м.) процессыг унагахгүй; дараагийн connect дахин холбогдоно.
  // Холболтын мөр, нууц үгийг биш — зөвхөн код, мессежийг бичнэ.
  pool.on('error', (err: Error & { code?: string }) => {
    logger.warn(`Сул холболтын алдаа: ${err.code ?? 'unknown'} ${err.message}`);
  });
  return pool;
}
