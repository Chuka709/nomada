import { z } from 'zod';

const Schema = z.object({
  // Postgres-т шууд: `gps_reporter` login, gps_reports-ийн гишүүн.
  REPORTS_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REPORTS_DB_ROLE: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).default('gps_reports'),
  REPORTS_DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).default(5_000),
  REPORTS_DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
  // Зөвхөн `positions` уншина, санах ой, thread хязгаартай хэрэглэгч.
  REPORTS_CLICKHOUSE_USER: z.string().min(1).default('gps_reports'),
  REPORTS_CLICKHOUSE_PASSWORD: z.string().default(''),
  REPORTS_CLICKHOUSE_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(60_000),
  CLICKHOUSE_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8123'),
  CLICKHOUSE_DATABASE: z.string().regex(/^\w+$/).default('gps'),
  /** Зэрэг ажиллах тайлан (өөр өөр байгууллагынх). */
  REPORTS_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  REPORTS_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
  /** Хуваарийн цаг болсныг шалгах давтамж. */
  REPORTS_SCHEDULE_POLL_MS: z.coerce.number().int().min(50).max(300_000).default(15_000),
  REPORTS_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(1_800_000).default(300_000),
  REPORTS_HOST: z.string().default('127.0.0.1'),
  REPORTS_PORT: z.coerce.number().int().min(0).max(65_535).default(9404),
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8333'),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().min(3).max(63).default('nomada-files'),
  S3_ACCESS_KEY_ID: z.string().min(1).default('nomada'),
  S3_SECRET_ACCESS_KEY: z.string().min(1).default('nomada_s3_local'),
  S3_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(30_000),
  S3_CREATE_BUCKET: z.stringbool().default(false),
});
export type ReportsEnv = z.infer<typeof Schema>;

export function loadReportsEnv(source: NodeJS.ProcessEnv = process.env): ReportsEnv {
  const r = Schema.safeParse(source);
  if (!r.success) {
    // Утгыг (нууц үг агуулж болно) хэвлэхгүй, зөвхөн замыг.
    throw new Error(`Reports-ийн тохиргоо буруу: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return r.data;
}
