import { z } from 'zod';
import { oidcUrl } from '../config/env';

const Schema = z.object({
  // Postgres-т шууд: `gps_purger` login, gps_purge-ийн гишүүн.
  PURGE_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  PURGE_DB_ROLE: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).default('gps_purge'),
  PURGE_DB_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(30_000),
  /** Нэг transaction-д устгах мөр. */
  PURGE_BATCH: z.coerce.number().int().min(1).max(20_000).default(2_000),
  PURGE_POLL_MS: z.coerce.number().int().min(50).max(3_600_000).default(30_000),
  /** Kafka relay, ClickHouse-ийн mutation-ийг нэг оролдлогод хүлээх дээд хугацаа. Амжаагүй бол дараагийн оролдлого үргэлжлүүлнэ. */
  PURGE_WAIT_MS: z.coerce.number().int().min(100).max(3_600_000).default(1_800_000),
  PURGE_HOST: z.string().default('127.0.0.1'),
  PURGE_PORT: z.coerce.number().int().min(0).max(65_535).default(9407),
  // Зөвхөн tenant_id-аар тоолж, устгадаг хэрэглэгч (infra/local/clickhouse/users.d/gps-purge.xml).
  PURGE_CLICKHOUSE_USER: z.string().min(1).default('gps_purge'),
  PURGE_CLICKHOUSE_PASSWORD: z.string().default(''),
  PURGE_CLICKHOUSE_TIMEOUT_MS: z.coerce.number().int().min(100).max(120_000).default(30_000),
  CLICKHOUSE_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8123'),
  CLICKHOUSE_DATABASE: z.string().regex(/^\w+$/).default('gps'),
  VALKEY_URL: z.url({ protocol: /^rediss?$/ }).default('redis://127.0.0.1:6379'),
  // Ажилтан, жолоочийн realm: бүртгэлийг нь устгах service account. Нууц нь заавал: дутуу бол хагас устгал болно.
  PURGE_USER_REALM_URL: oidcUrl,
  PURGE_USER_IDP_CLIENT_SECRET: z.string().min(8),
  PURGE_DRIVER_REALM_URL: oidcUrl,
  PURGE_DRIVER_IDP_CLIENT_SECRET: z.string().min(8),
  PURGE_IDP_CLIENT_ID: z.string().min(1).max(255).default('nomada-provisioner'),
  PURGE_IDP_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(5_000),
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8333'),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z.string().min(3).max(63).default('nomada-files'),
  S3_ACCESS_KEY_ID: z.string().min(1).default('nomada'),
  S3_SECRET_ACCESS_KEY: z.string().min(1).default('nomada_s3_local'),
  S3_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(30_000),
  S3_CREATE_BUCKET: z.stringbool().default(false),
});
export type PurgeEnv = z.infer<typeof Schema>;

export function loadPurgeEnv(source: NodeJS.ProcessEnv = process.env): PurgeEnv {
  const r = Schema.safeParse(source);
  if (!r.success) {
    // Утгыг (нууц үг агуулж болно) хэвлэхгүй, зөвхөн замыг.
    throw new Error(`Purge-ийн тохиргоо буруу: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  }
  return r.data;
}
