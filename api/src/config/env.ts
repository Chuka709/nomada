import { z } from 'zod';
import { WebhookKey } from '../notify/notify-env';

// Token-ийн issuer/JWKS: https, эсвэл зөвхөн local-д http://localhost (docs/05 — token-ийг шифргүй сувгаар биш).
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
export const oidcUrl = z
  .url({ protocol: /^https?$/ })
  .refine((v) => {
    const u = new URL(v);
    return u.protocol === 'https:' || LOCAL_HOSTS.has(u.hostname);
  }, 'https шаардлагатай (http зөвхөн localhost)')
  .transform((v) => v.replace(/\/+$/, ''));

// Хилийн оролт: env-ийг эхлэхэд нэг удаа шалгана (docs/14). Үл мэдэгдэх хувьсагчийг тоохгүй.
// Командад шууд орно: зөвхөн домэйны тэмдэгт. Teltonika 55 тэмдэгтээс уртыг хүлээж авахгүй.
const DeviceHost = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.string().max(55).regex(/^(?=.*[a-z])[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/).optional(),
);

const StatusUrl = z.preprocess(
  (v) => (v === '' ? undefined : v),
  z.url({ protocol: /^https?$/ }).transform((v) => v.replace(/\/+$/, '')).optional(),
);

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
  // Prometheus `/metrics` (docs/18-slo.md): тусдаа порт, зөвхөн дотоод сүлжээнд. 0 бол унтраана.
  METRICS_HOST: z.string().default('127.0.0.1'),
  METRICS_PORT: z.coerce.number().int().min(0).max(65_535).default(9408),
  // Урд байрлах load balancer-ийн хаяг (таслалаар, CIDR болно). Хоосон бол X-Forwarded-For-ыг тоохгүй.
  TRUSTED_PROXIES: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.union([z.ipv4(), z.ipv6(), z.cidrv4(), z.cidrv6()]))),
  // Keycloak realm (local: http://localhost:8180/realms/gps). Token-ийн `iss` яг үүнтэй тэнцүү байх ёстой.
  OIDC_ISSUER: oidcUrl,
  OIDC_AUDIENCE: z.string().min(1).max(255).default('gps-api'),
  // Анхдагч: <issuer>/protocol/openid-connect/certs (Keycloak).
  OIDC_JWKS_URL: oidcUrl.optional(),
  OIDC_JWKS_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2_000),
  // OIDC_ISSUER-ийн realm-д ажилтан урих service account (M09). Нууц — хэвлэхгүй. Хоосон бол урих боломж хаалттай (503).
  USER_IDP_CLIENT_ID: z.string().min(1).max(255).default('nomada-provisioner'),
  USER_IDP_CLIENT_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(8).optional()),
  // Realm-ийн дотоод сүлжээний хаяг (`…/realms/gps`). Хоосон бол OIDC_ISSUER.
  USER_IDP_REALM_URL: z.preprocess((v) => (v === '' ? undefined : v), oidcUrl.optional()),
  USER_IDP_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(2_000),
  // Имэйлээр ирсэн холбоосоор тохиргоогоо дуусгаад буцах вэб; realm-ийн WEB_CLIENT_ID-ийн redirect жагсаалтад байх ёстой.
  // Төхөөрөмжид бичих хаяг (M08 тохируулах заавар): gateway-ийн домэйн, домэйн дэмжихгүй загварт IP, нөөц сервер.
  // Хоосон бол зааварт «хаяг тохируулаагүй» гэж гарна.
  DEVICE_SERVER_HOST: DeviceHost,
  DEVICE_SERVER_IP: z.preprocess((v) => (v === '' ? undefined : v), z.ipv4().optional()),
  DEVICE_BACKUP_HOST: DeviceHost,
  WEB_URL: z.url({ protocol: /^https?$/ }).default('http://localhost:3000').transform((v) => v.replace(/\/+$/, '')),
  WEB_CLIENT_ID: z.string().min(1).max(255).default('gps-web'),
  // Жолоочийн апп (ADR-0022): тусдаа realm. Хоосон бол жолоочийн token, эрх нээх боломж хаалттай (503).
  DRIVER_OIDC_ISSUER: z.preprocess((v) => (v === '' ? undefined : v), oidcUrl.optional()),
  DRIVER_OIDC_AUDIENCE: z.string().min(1).max(255).default('nomada-my-api'),
  DRIVER_OIDC_JWKS_URL: z.preprocess((v) => (v === '' ? undefined : v), oidcUrl.optional()),
  // Зөвхөн жолоочийн realm-д хэрэглэгч үүсгэх service account. Нууц — хэвлэхгүй.
  DRIVER_IDP_CLIENT_ID: z.string().min(1).max(255).default('nomada-provisioner'),
  DRIVER_IDP_CLIENT_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(8).optional()),
  // Realm-ийн дотоод сүлжээний хаяг (`…/realms/nomada-drivers`): /admin нь интернэтээс хаалттай байх ёстой тул
  // нийтийн issuer-ээр хүрэхгүй. Хоосон бол DRIVER_OIDC_ISSUER.
  DRIVER_IDP_REALM_URL: z.preprocess((v) => (v === '' ? undefined : v), oidcUrl.optional()),
  // Нэг дуудлагын хугацаа. Нэг үйлдэлд хэд хэдэн дуудлага ордог: нийт нь вэбийн API_TIMEOUT_MS (10 с)-ээс бага.
  DRIVER_IDP_TIMEOUT_MS: z.coerce.number().int().min(100).max(10_000).default(2_000),
  // Суурилуулагч (ADR-0023): байгууллагагүй realm. Хоосон бол хаалттай (503).
  INSTALLER_OIDC_ISSUER: z.preprocess((v) => (v === '' ? undefined : v), oidcUrl.optional()),
  INSTALLER_OIDC_AUDIENCE: z.string().min(1).max(255).default('nomada-install-api'),
  INSTALLER_OIDC_JWKS_URL: z.preprocess((v) => (v === '' ? undefined : v), oidcUrl.optional()),
  // Зөвхөн суурилуулагчийн realm-д хэрэглэгч үүсгэх service account. Нууц — хэвлэхгүй.
  INSTALLER_IDP_CLIENT_ID: z.string().min(1).max(255).default('nomada-provisioner'),
  INSTALLER_IDP_CLIENT_SECRET: z.preprocess((v) => (v === '' ? undefined : v), z.string().min(8).optional()),
  // Сүүлийн төлөв (stream бичнэ). Local: compose-ийн valkey.
  VALKEY_URL: z.url({ protocol: /^rediss?$/ }).default('redis://127.0.0.1:6379'),
  VALKEY_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(2_000),
  VALKEY_COMMAND_TIMEOUT_MS: z.coerce.number().int().min(50).max(30_000).default(1_000),
  // Valkey унтарсан үед сүүлийн төлөвийг эндээс (docs/12). HTTP интерфэйс; production-д зөвхөн унших хэрэглэгч.
  CLICKHOUSE_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8123'),
  CLICKHOUSE_DATABASE: z.string().regex(/^\w+$/).default('gps'),
  CLICKHOUSE_USER: z.string().min(1).default('gps_api'),
  CLICKHOUSE_PASSWORD: z.string().default(''),
  CLICKHOUSE_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(3_000),
  // Нэг байгууллагын зэрэг явах түүхийн асуулга (процесс бүрд): илүү нь дараалалд хүлээнэ.
  CLICKHOUSE_TENANT_PARALLEL: z.coerce.number().int().min(1).max(100).default(8),
  CLICKHOUSE_STATE_LOOKBACK_DAYS: z.coerce.number().int().min(1).max(730).default(30),
  // Объект сан (ADR-0007): зөвхөн S3 API. Local: SeaweedFS (`make dev-up-storage`).
  S3_ENDPOINT: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8333'),
  S3_REGION: z.string().min(1).default('us-east-1'),
  S3_BUCKET: z
    .string()
    .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/)
    .default('nomada-files'),
  S3_ACCESS_KEY_ID: z.string().min(1).default('nomada'),
  S3_SECRET_ACCESS_KEY: z.string().min(1).default('nomada_s3_local'),
  // Нэг үйлдлийн нийт хугацаа (давталттай). Вэбийн proxy-гийн API_TIMEOUT_MS (10 с)-ээс бага.
  S3_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(6_000),
  // Зөвхөн local/тест: bucket байхгүй бол үүсгэнэ. Production-д bucket-ийг дэд бүтэц үүсгэнэ.
  S3_CREATE_BUCKET: z.stringbool().default(false),
  // Зам дээр тааруулах, маршрут (ADR-0018). Зөвхөн дотоод сүлжээнд. Local: `make dev-up-route`.
  VALHALLA_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8002'),
  // Нэг хуудсыг тааруулах нийт хугацаа. Вэбийн proxy-гийн API_TIMEOUT_MS (10 с)-ээс бага.
  VALHALLA_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(7_000),
  OIDC_CLOCK_TOLERANCE_SEC: z.coerce.number().int().min(0).max(120).default(30),
  // Centrifugo-гийн client.token.hmac_secret_key (local: infra/local/centrifugo/config.json). Нууц — хэвлэхгүй.
  CENTRIFUGO_TOKEN_HMAC_SECRET: z.string().min(16),
  CENTRIFUGO_TOKEN_TTL_SEC: z.coerce.number().int().min(60).max(3_600).default(600),
  // Клиентийн холбогдох WebSocket хаяг (хариунд буцаана).
  // Анхааруулгын хүргэлт (ADR-0019 §7): хоосон бол тухайн боломж 503. Түлхүүр notify процессынхтой ижил — хэвлэхгүй.
  TELEGRAM_BOT_USERNAME: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^\w{5,32}$/).optional()),
  WEBHOOK_SECRET_KEY: WebhookKey,
  // Зөвхөн local: http://localhost хүлээн авагч бүртгэнэ.
  WEBHOOK_ALLOW_LOCAL: z.stringbool().default(false),
  // Жолоочийн (ADR-0022 §7), анхааруулгын push: нууц биш, notify процессын VAPID_PRIVATE_KEY-ийн хос. Хоосон бол апп мэдэгдэл санал болгохгүй.
  VAPID_PUBLIC_KEY: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^B[\w-]{86}$/).optional()),
  // Зөвхөн local, тест: http://localhost push үйлчилгээ бүртгэнэ.
  PUSH_ALLOW_LOCAL: z.stringbool().default(false),
  CENTRIFUGO_WS_URL: z.url({ protocol: /^wss?$/ }).default('ws://localhost:8000/connection/websocket'),
  // Чатын дохио нийтлэх сервер талын API (ADR-0022 §6). Зөвхөн дотоод сүлжээнд; түлхүүр нууц — хэвлэхгүй.
  CENTRIFUGO_API_URL: z.url({ protocol: /^https?$/ }).default('http://127.0.0.1:8000'),
  CENTRIFUGO_API_KEY: z.string().min(1).default('local_api_key'),
  // Нийтийн төлөвийн хуудас (ADR-0028): процессуудын дотоод хаяг. Хоосон бол тэр хэсэг «тодорхойгүй» гарна.
  STATUS_GATEWAY_URL: StatusUrl,
  STATUS_STREAM_URL: StatusUrl,
  STATUS_ALERTS_URL: StatusUrl,
  STATUS_NOTIFY_URL: StatusUrl,
  STATUS_REPORTS_URL: StatusUrl,
  // host:port, таслалаар.
  STATUS_KAFKA_BROKERS: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^[\w.-]+:\d{1,5}(\s*,\s*[\w.-]+:\d{1,5})*$/).optional()),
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
