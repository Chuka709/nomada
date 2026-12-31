// Серверийн тохиргоо (NEXT_PUBLIC биш — браузерт хэзээ ч хүрэхгүй). Эхний хэрэглээнд нэг удаа шалгана.
import 'server-only';
import { z } from 'zod';

/** Нэвтрэлтийн нэг тал: ажилтны вэб (`/`), жолоочийн апп (`/m`, ADR-0022), суурилуулагчийн горим (`/m/install`, ADR-0023).
 * Cookie, хугацаа, буцах хаяг тусдаа. */
export interface Realm {
  kind: 'staff' | 'driver' | 'installer';
  /** Cookie-ийн `Path` ба `/auth/*` замын угтвар. */
  base: '' | '/m' | '/m/install';
  sessionCookie: string;
  txCookie: string;
  /** Cookie-ийн дээд хугацаа; бодит хүчинтэй эсэхийг Keycloak-ийн refresh token шийднэ. */
  sessionTtlSec: number;
  home: string;
  /** Аль ч байгууллагад уягдаагүй бүртгэл: token-д `tenant_id` байхгүй. */
  tenantless: boolean;
}
export const STAFF: Realm = {
  kind: 'staff',
  base: '',
  sessionCookie: 'nomada_session',
  txCookie: 'nomada_auth_tx',
  // gps-realm.json-ийн `ssoSession*`-тай ижил (`session.test.ts` шалгана).
  sessionTtlSec: 14 * 24 * 60 * 60,
  home: '/today',
  tenantless: false,
};
export const DRIVER: Realm = {
  kind: 'driver',
  base: '/m',
  sessionCookie: 'nomada_driver_session',
  txCookie: 'nomada_driver_auth_tx',
  sessionTtlSec: 30 * 24 * 60 * 60,
  home: '/m/home',
  tenantless: false,
};
export const INSTALLER: Realm = {
  kind: 'installer',
  base: '/m/install',
  sessionCookie: 'nomada_installer_session',
  txCookie: 'nomada_installer_auth_tx',
  sessionTtlSec: 30 * 24 * 60 * 60,
  home: '/m/install/jobs',
  tenantless: true,
};

const httpUrl = z.url({ protocol: /^https?$/ }).transform((u) => u.replace(/\/+$/, ''));

const Schema = z
  .object({
    APP_URL: httpUrl.default('http://localhost:3000'),
    API_URL: httpUrl.default('http://localhost:3100'),
    // Харилцагчийн программ шууд дуудах API-ийн нийтийн хаяг: `/developers` баримтын жишээнд.
    API_PUBLIC_URL: httpUrl.default('http://localhost:3100'),
    OIDC_ISSUER: httpUrl,
    OIDC_CLIENT_ID: z.string().min(1).default('gps-web'),
    // Keycloak-ийн дотоод сүлжээний хаяг (`http://keycloak:8180`). Хоосон бол сервер ч issuer-ийн нийтийн хаягаар ярина.
    OIDC_INTERNAL_ORIGIN: z.preprocess(
      (v) => (v === '' ? undefined : v),
      httpUrl.refine((u) => new URL(u).origin === u, { error: 'зөвхөн http(s)://host[:port]' }).optional(),
    ),
    // Жолоочийн апп (`/m`). Хоосон бол хаалттай.
    DRIVER_OIDC_ISSUER: z.preprocess((v) => (v === '' ? undefined : v), httpUrl.optional()),
    DRIVER_OIDC_CLIENT_ID: z.string().min(1).default('nomada-driver-app'),
    // Суурилуулагчийн горим (`/m/install`). Хоосон бол хаалттай.
    INSTALLER_OIDC_ISSUER: z.preprocess((v) => (v === '' ? undefined : v), httpUrl.optional()),
    INSTALLER_OIDC_CLIENT_ID: z.string().min(1).default('nomada-installer-app'),
    // Session cookie-г шифрлэх түлхүүр (≥ 32 тэмдэгт). Production-д нууцын сангаас.
    SESSION_SECRET: z.string().min(32),
    // Бодит цагийн холболтын хаяг, CSP-д (`csp.ts`). Жолоочийн аппынх build-д ордог (`next.config.ts`).
    REALTIME_ORIGIN: z
      .string()
      .regex(/^wss?:\/\/[\w.-]+(:\d+)?$/, 'ws(s)://host[:port] байна')
      .default('ws://localhost:8000'),
    // Нийтийн төлөвийн хуудас (ADR-0028). Хоосон бол холбоос гарахгүй.
    STATUS_URL: z.preprocess((v) => (v === '' ? undefined : v), httpUrl.optional()),
    API_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
    OIDC_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
  })
  .refine((e) => e.OIDC_ISSUER.startsWith('https://') || isLocal(e.OIDC_ISSUER), {
    error: 'OIDC_ISSUER нь https эсвэл localhost байх ёстой',
    path: ['OIDC_ISSUER'],
  })
  // Мартвал хөтөч холболтыг хааж, машин, анхааруулга, чат чимээгүй хоцорно.
  .refine((e) => !e.APP_URL.startsWith('https://') || e.REALTIME_ORIGIN.startsWith('wss://'), {
    error: 'production-д wss:// хаяг заавал',
    path: ['REALTIME_ORIGIN'],
  })
  .refine((e) => !e.APP_URL.startsWith('https://') || e.API_PUBLIC_URL.startsWith('https://'), {
    error: 'production-д https:// хаяг заавал',
    path: ['API_PUBLIC_URL'],
  })
  .refine(
    (e) => !e.DRIVER_OIDC_ISSUER || e.DRIVER_OIDC_ISSUER.startsWith('https://') || isLocal(e.DRIVER_OIDC_ISSUER),
    {
      error: 'DRIVER_OIDC_ISSUER нь https эсвэл localhost байх ёстой',
      path: ['DRIVER_OIDC_ISSUER'],
    },
  )
  .refine(
    (e) =>
      !e.INSTALLER_OIDC_ISSUER || e.INSTALLER_OIDC_ISSUER.startsWith('https://') || isLocal(e.INSTALLER_OIDC_ISSUER),
    {
      error: 'INSTALLER_OIDC_ISSUER нь https эсвэл localhost байх ёстой',
      path: ['INSTALLER_OIDC_ISSUER'],
    },
  );

export type ServerEnv = z.infer<typeof Schema> & { realm: Realm };

function isLocal(url: string): boolean {
  const { hostname } = new URL(url);
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

export function parseServerEnv(src: Record<string, string | undefined>): ServerEnv {
  const r = Schema.safeParse(src);
  if (!r.success) {
    const fields = r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`web серверийн тохиргоо буруу — ${fields}`);
  }
  return { ...r.data, realm: STAFF };
}

/** Жолоочийн талын тохиргоо: ижил модулиуд өөр issuer, cookie-гоор ажиллана. Тохируулаагүй бол `null`. */
export function driverEnv(env: ServerEnv = serverEnv()): ServerEnv | null {
  if (!env.DRIVER_OIDC_ISSUER) return null;
  return { ...env, OIDC_ISSUER: env.DRIVER_OIDC_ISSUER, OIDC_CLIENT_ID: env.DRIVER_OIDC_CLIENT_ID, realm: DRIVER };
}
/** Суурилуулагчийн тал. Тохируулаагүй бол `null`. */
export function installerEnv(env: ServerEnv = serverEnv()): ServerEnv | null {
  if (!env.INSTALLER_OIDC_ISSUER) return null;
  return {
    ...env,
    OIDC_ISSUER: env.INSTALLER_OIDC_ISSUER,
    OIDC_CLIENT_ID: env.INSTALLER_OIDC_CLIENT_ID,
    realm: INSTALLER,
  };
}

let cached: ServerEnv | undefined;
export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}

/** https дээр ажиллах үед cookie Secure байна (local http-д биш). */
export const isSecureApp = (env: ServerEnv): boolean => env.APP_URL.startsWith('https://');
export const isLocalIssuer = (env: ServerEnv): boolean => isLocal(env.OIDC_ISSUER);
