import { z } from 'zod';

const key = z
  .base64()
  .transform((v) => Buffer.from(v, 'base64'))
  .refine((b) => b.length === 32, 'base64-аар 32 байт байх ёстой');
/** Webhook-ийн түлхүүр шифрлэх нууц: API (бичнэ) ба notify (уншина) ижил утгатай. Хэвлэхгүй. */
export const WebhookKey = z.preprocess((v) => (v === '' ? undefined : v), key.optional());
const blank = <T extends z.ZodType>(t: T) => z.preprocess((v) => (v === '' ? undefined : v), t.optional());

const Schema = z.object({
  // Postgres-т шууд (PgBouncer биш): `gps_notifier` login, gps_notify-ийн гишүүн.
  NOTIFY_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  NOTIFY_DB_ROLE: z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/).default('gps_notify'),
  NOTIFY_DB_POOL_MAX: z.coerce.number().int().min(2).max(20).default(6),
  NOTIFY_DB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(100).default(5_000),
  NOTIFY_DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
  NOTIFY_POLL_MS: z.coerce.number().int().min(50).max(60_000).default(1_000),
  NOTIFY_SEND_TIMEOUT_MS: z.coerce.number().int().min(100).max(30_000).default(10_000),
  // /healthz, /metrics.
  NOTIFY_HOST: z.string().default('127.0.0.1'),
  NOTIFY_PORT: z.coerce.number().int().min(0).max(65_535).default(9403),
  // Мэдэгдэл доторх холбоос.
  WEB_URL: z.url({ protocol: /^https?$/ }).transform((v) => v.replace(/\/+$/, '')),
  // Нэвтрэлтийн түүх (M09): ажилтан, жолооч, суурилуулагчийн realm, тус бүрд зөвхөн `view-events` эрхтэй client. Нууц нь
  // хоосон realm-ийг цуглуулахгүй.
  LOGIN_EVENTS_REALM_URL: blank(z.url({ protocol: /^https?$/ })),
  LOGIN_EVENTS_CLIENT_ID: z.string().min(1).default('nomada-login-events'),
  LOGIN_EVENTS_CLIENT_SECRET: blank(z.string()),
  LOGIN_EVENTS_DRIVER_REALM_URL: blank(z.url({ protocol: /^https?$/ })),
  LOGIN_EVENTS_DRIVER_CLIENT_SECRET: blank(z.string()),
  LOGIN_EVENTS_INSTALLER_REALM_URL: blank(z.url({ protocol: /^https?$/ })),
  LOGIN_EVENTS_INSTALLER_CLIENT_SECRET: blank(z.string()),
  LOGIN_EVENTS_POLL_MS: z.coerce.number().int().min(50).max(600_000).default(15_000),
  // Байхгүй бол тухайн суваг ажиллахгүй (бусад нь ажиллана).
  SMTP_HOST: blank(z.string()),
  SMTP_PORT: z.coerce.number().int().min(1).max(65_535).default(587),
  SMTP_SECURE: z.stringbool().default(false),
  SMTP_USER: blank(z.string()),
  SMTP_PASSWORD: blank(z.string()),
  SMTP_FROM: z.string().min(3).default('Nomada <no-reply@nomada.local>'),
  // Харилцагчийн шинэ хүсэлт очих манай хайрцаг. Хоосон бол ажилтан зөвхөн админ вэбээс харна.
  SUPPORT_EMAIL: blank(z.email()),
  ADMIN_WEB_URL: blank(z.url({ protocol: /^https?$/ }).transform((v) => v.replace(/\/+$/, ''))),
  TELEGRAM_BOT_TOKEN: blank(z.string().regex(/^\d+:[\w-]+$/)),
  TELEGRAM_API_URL: z.url({ protocol: /^https?$/ }).default('https://api.telegram.org').transform((v) => v.replace(/\/+$/, '')),
  // Олон notify процесстэй бол зөвхөн нэгд нь true: Telegram зэрэг хоёр асуултыг татгалздаг.
  TELEGRAM_POLL: z.stringbool().default(true),
  WEBHOOK_SECRET_KEY: WebhookKey,
  // Зөвхөн local: http://localhost хүлээн авагч руу илгээнэ.
  WEBHOOK_ALLOW_LOCAL: z.stringbool().default(false),
  // Жолоочийн push (ADR-0022 §7). API-ийн VAPID_PUBLIC_KEY-ийн хос; солибол бүх төхөөрөмж дахин бүртгүүлнэ.
  VAPID_PRIVATE_KEY: blank(z.string().regex(/^[\w-]{43}$/, 'base64url-аар 32 байт байх ёстой')),
  // Push үйлчилгээ асуудал гарвал холбогдох хаяг: mailto: эсвэл https:.
  VAPID_SUBJECT: z.string().regex(/^(mailto:\S+@\S+|https:\/\/\S+)$/).optional(),
  // Зөвхөн local, тест: http://localhost push үйлчилгээ рүү илгээнэ.
  PUSH_ALLOW_LOCAL: z.stringbool().default(false),
}).refine((e) => !e.VAPID_PRIVATE_KEY || e.VAPID_SUBJECT, { path: ['VAPID_SUBJECT'], error: 'VAPID_PRIVATE_KEY-тэй хамт заавал' })
  .refine((e) => !e.SUPPORT_EMAIL || e.ADMIN_WEB_URL, { path: ['ADMIN_WEB_URL'], error: 'SUPPORT_EMAIL-тэй хамт заавал' })
  .refine((e) => !e.LOGIN_EVENTS_CLIENT_SECRET || e.LOGIN_EVENTS_REALM_URL, { path: ['LOGIN_EVENTS_REALM_URL'], error: 'LOGIN_EVENTS_CLIENT_SECRET-тэй хамт заавал' })
  .refine((e) => !e.LOGIN_EVENTS_DRIVER_CLIENT_SECRET || e.LOGIN_EVENTS_DRIVER_REALM_URL, { path: ['LOGIN_EVENTS_DRIVER_REALM_URL'], error: 'LOGIN_EVENTS_DRIVER_CLIENT_SECRET-тэй хамт заавал' })
  .refine((e) => !e.LOGIN_EVENTS_INSTALLER_CLIENT_SECRET || e.LOGIN_EVENTS_INSTALLER_REALM_URL, { path: ['LOGIN_EVENTS_INSTALLER_REALM_URL'], error: 'LOGIN_EVENTS_INSTALLER_CLIENT_SECRET-тэй хамт заавал' });
export type NotifyEnv = z.infer<typeof Schema>;

export function loadNotifyEnv(source: NodeJS.ProcessEnv = process.env): NotifyEnv {
  const r = Schema.safeParse(source);
  if (!r.success) {
    // Утгыг (нууц үг агуулж болно) хэвлэхгүй, зөвхөн замыг.
    const issues = r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Notify-ийн тохиргоо буруу: ${issues}`);
  }
  return r.data;
}
