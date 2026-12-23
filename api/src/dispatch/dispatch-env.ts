import { z } from 'zod';

const Schema = z.object({
  // Postgres-т шууд: `gps_dispatcher` login, gps_dispatch-ийн гишүүн.
  DISPATCH_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  DISPATCH_DB_ROLE: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).default('gps_dispatch'),
  DISPATCH_DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).default(5_000),
  DISPATCH_DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
  /** Маршрут бүрийг хэдэн секунд тутам шинэчлэх. */
  DISPATCH_EVERY_S: z.coerce.number().int().min(1).max(3_600).default(60),
  DISPATCH_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(2_000),
  /** Зэрэг тооцох маршрут: Valhalla-гийн ачаалал. */
  DISPATCH_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  DISPATCH_HOST: z.string().default('127.0.0.1'),
  DISPATCH_PORT: z.coerce.number().int().min(0).max(65_535).default(9406),
  VALHALLA_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8002'),
  VALHALLA_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(7_000),
  VALKEY_URL: z.url({ protocol: /^rediss?$/ }).default('redis://127.0.0.1:6379'),
  VALKEY_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2_000),
  VALKEY_COMMAND_TIMEOUT_MS: z.coerce.number().int().min(50).max(30_000).default(1_000),
  // Машины хурдны засвар: зөвхөн `positions` уншдаг хэрэглэгч.
  CLICKHOUSE_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8123'),
  CLICKHOUSE_DATABASE: z.string().regex(/^\w+$/).default('gps'),
  REPORTS_CLICKHOUSE_USER: z.string().min(1).default('gps_reports'),
  REPORTS_CLICKHOUSE_PASSWORD: z.string().default(''),
  DISPATCH_CLICKHOUSE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
});
export type DispatchEnv = z.infer<typeof Schema>;

export function loadDispatchEnv(source: NodeJS.ProcessEnv = process.env): DispatchEnv {
  const r = Schema.safeParse(source);
  if (!r.success) {
    // Утгыг (нууц үг агуулж болно) хэвлэхгүй, зөвхөн замыг.
    throw new Error(`Dispatch-ийн тохиргоо буруу: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return r.data;
}
