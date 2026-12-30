import { z } from 'zod';
import { oidcUrl } from '../config/env';

// Админ API-ийн тохиргоо (ADR-0016). Харилцагчийн API-ийн env-ээс бүрэн тусдаа: өөр сангийн login, өөр realm,
// өөр порт. Ингэснээр нэг процессын тохиргооны алдаа нөгөөгийн эрхийг өгөхгүй.
const AdminEnvSchema = z.object({
  // Postgres-т шууд (PgBouncer биш): `gps_admin_api` login (gps_platform-ийн гишүүн). Харилцагчийн `gps_api`-аар
  // холбогдвол boot зогсоно (src/db/platform-login.ts).
  ADMIN_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  ADMIN_DB_ROLE: z
    .string()
    .regex(/^[a-z_][a-z0-9_]{0,62}$/)
    .default('gps_platform'),
  ADMIN_DB_POOL_MAX: z.coerce.number().int().min(1).max(20).default(4),
  ADMIN_DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).default(5_000),
  ADMIN_DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(600_000).default(5_000),
  // Production-д зөвхөн дотоод сүлжээ/VPN (ADR-0016). Анхдагч нь loopback.
  ADMIN_HOST: z.string().default('127.0.0.1'),
  ADMIN_PORT: z.coerce.number().int().min(1).max(65_535).default(3200),
  // `nomada-staff` realm (local: http://localhost:8180/realms/nomada-staff).
  ADMIN_OIDC_ISSUER: oidcUrl,
  ADMIN_OIDC_AUDIENCE: z.string().min(1).max(255).default('gps-admin-api'),
  ADMIN_OIDC_JWKS_URL: oidcUrl.optional(),
  ADMIN_OIDC_JWKS_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2_000),
  ADMIN_OIDC_CLOCK_TOLERANCE_SEC: z.coerce.number().int().min(0).max(120).default(30),
  // Анхны эзэн урих: харилцагчийн realm (`gps`) ба түүний service account. Хоосон бол урих боломж хаалттай (503).
  ADMIN_USER_OIDC_ISSUER: z.preprocess((v) => (v === '' ? undefined : v), oidcUrl.optional()),
  ADMIN_USER_IDP_CLIENT_ID: z.string().min(1).max(255).default('nomada-provisioner'),
  ADMIN_USER_IDP_CLIENT_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(8).optional()),
  ADMIN_USER_IDP_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(2_000),
  // Харилцагчийн вэб: урилга, «хэрэглэгчээр харах» холбоос. Бусад процесстой ижил нэр (`ADMIN_WEB_URL` нь админ вэбийнх, notify уншина).
  WEB_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3000').transform((v) => v.replace(/\/+$/, '')),
  ADMIN_WEB_CLIENT_ID: z.string().min(1).max(255).default('gps-web'),
  // Tenant-гүй `undecoded_packets`-ийг л уншдаг хэрэглэгч (ADR-0016 §5; local: infra/local/clickhouse/users.d).
  ADMIN_CLICKHOUSE_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8123'),
  ADMIN_CLICKHOUSE_DATABASE: z.string().regex(/^\w+$/).default('gps'),
  ADMIN_CLICKHOUSE_USER: z.string().min(1).default('gps_admin'),
  ADMIN_CLICKHOUSE_PASSWORD: z.string().default(''),
  ADMIN_CLICKHOUSE_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(5_000),
});

export type AdminEnv = z.infer<typeof AdminEnvSchema>;

export const ADMIN_ENV = Symbol('ADMIN_ENV');

export function loadAdminEnv(source: NodeJS.ProcessEnv = process.env): AdminEnv {
  const parsed = AdminEnvSchema.safeParse(source);
  if (!parsed.success) {
    // Утгыг (нууц үг агуулж болно) хэвлэхгүй, зөвхөн замыг.
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Админ API-ийн тохиргоо буруу: ${issues}`);
  }
  const env = parsed.data;
  // Харилцагчийн realm-ийн token-ийг хүлээж авахгүй байх баталгаа: issuer/audience нь харилцагчийнхтай давхцахгүй.
  if (env.ADMIN_OIDC_AUDIENCE === 'gps-api') throw new Error('ADMIN_OIDC_AUDIENCE нь харилцагчийн audience биш байх ёстой');
  if (/\/realms\/gps$/.test(env.ADMIN_OIDC_ISSUER)) {
    throw new Error('ADMIN_OIDC_ISSUER нь харилцагчийн `gps` realm биш байх ёстой');
  }
  return env;
}
