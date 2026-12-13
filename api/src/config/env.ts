import { z } from 'zod';

// Хилийн оролт: env-ийг эхлэхэд нэг удаа шалгана (docs/14). Үл мэдэгдэх хувьсагчийг тоохгүй.
const EnvSchema = z.object({
  // Local: PgBouncer (6432, transaction mode). Шууд 5432 биш — docs/17, CLAUDE.md «Local орчин».
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  // withTenant() transaction бүрт SET LOCAL ROLE хийх role (RLS policy-ууд TO gps_app).
  DB_APP_ROLE: z
    .string()
    .regex(/^[a-z_][a-z0-9_]{0,62}$/)
    .default('gps_app'),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).default(5_000),
  // docs/15: API асуулга 5 сек.
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(600_000).default(5_000),
  DB_LOCK_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(2_000),
  // fn гадны I/O хүлээж PgBouncer-ийн server холболтыг барихаас сэргийлнэ.
  DB_IDLE_IN_TX_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(10_000),
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
});

export type Env = z.infer<typeof EnvSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    // Утгыг (нууц үг агуулж болно) хэвлэхгүй, зөвхөн замыг.
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Орчны тохиргоо буруу: ${issues}`);
  }
  return parsed.data;
}
