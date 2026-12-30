// Админ вэбийн серверийн тохиргоо. `web/src/server/env.ts`-ийн оронд: хуулсан нэвтрэлт, proxy үүнийг ашиглана.
import 'server-only';
import { z } from 'zod';

export interface Realm {
  kind: 'staff';
  base: '';
  sessionCookie: string;
  txCookie: string;
  sessionTtlSec: number;
  home: string;
  tenantless: true;
}
export const STAFF: Realm = {
  kind: 'staff',
  base: '',
  // Local-д хоёр вэб нэг хост дээр: cookie-ийн нэр өөр байх ёстой.
  sessionCookie: 'nomada_admin_session',
  txCookie: 'nomada_admin_auth_tx',
  // `nomada-staff` realm-ийн SSO-ийн дээд хугацаа.
  sessionTtlSec: 8 * 60 * 60,
  home: '/',
  tenantless: true,
};

const httpUrl = z.url({ protocol: /^https?$/ }).transform((u) => u.replace(/\/+$/, ''));

const Schema = z
  .object({
    APP_URL: httpUrl.default('http://localhost:3002'),
    API_URL: httpUrl.default('http://localhost:3200/admin'),
    OIDC_ISSUER: httpUrl,
    OIDC_CLIENT_ID: z.string().min(1).default('gps-admin'),
    // Keycloak-ийн дотоод сүлжээний хаяг (`http://keycloak:8180`). Хоосон бол сервер ч issuer-ийн нийтийн хаягаар ярина.
    OIDC_INTERNAL_ORIGIN: z.preprocess(
      (v) => (v === '' ? undefined : v),
      httpUrl.refine((u) => new URL(u).origin === u, { error: 'зөвхөн http(s)://host[:port]' }).optional(),
    ),
    CUSTOMER_WEB_URL: httpUrl.default('http://localhost:3000'),
    SESSION_SECRET: z.string().min(32),
    // Нийтийн төлөвийн хуудас (ADR-0028): Keycloak унасан үеийн алдаанд хаяг нь гарна. Хоосон байж болно.
    STATUS_URL: z.preprocess((v) => (v === '' ? undefined : v), httpUrl.optional()),
    API_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
    OIDC_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
  })
  .refine((e) => e.OIDC_ISSUER.startsWith('https://') || isLocal(e.OIDC_ISSUER), {
    error: 'OIDC_ISSUER нь https эсвэл localhost байх ёстой',
    path: ['OIDC_ISSUER'],
  })
  .refine((e) => !/\/realms\/gps$/.test(e.OIDC_ISSUER), {
    error: 'харилцагчийн realm биш, ажилтны realm байх ёстой',
    path: ['OIDC_ISSUER'],
  })
  .refine((e) => !(e.APP_URL.startsWith('https://') && e.SESSION_SECRET.startsWith('local_only')), {
    error: 'жишээ түлхүүрээр production асахгүй',
    path: ['SESSION_SECRET'],
  });

export type ServerEnv = z.infer<typeof Schema> & { realm: Realm };

function isLocal(url: string): boolean {
  const { hostname } = new URL(url);
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

export function parseServerEnv(src: Record<string, string | undefined>): ServerEnv {
  const r = Schema.safeParse(src);
  if (!r.success) {
    const fields = r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Админ вэбийн тохиргоо буруу — ${fields}`);
  }
  return { ...r.data, realm: STAFF };
}

let cached: ServerEnv | undefined;
export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}

export const isSecureApp = (env: ServerEnv): boolean => env.APP_URL.startsWith('https://');
export const isLocalIssuer = (env: ServerEnv): boolean => isLocal(env.OIDC_ISSUER);
