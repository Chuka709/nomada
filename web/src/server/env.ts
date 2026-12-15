// Серверийн тохиргоо (NEXT_PUBLIC биш — браузерт хэзээ ч хүрэхгүй). Эхний хэрэглээнд нэг удаа шалгана.
import 'server-only';
import { z } from 'zod';

const httpUrl = z
  .url({ protocol: /^https?$/ })
  .transform((u) => u.replace(/\/+$/, ''));

const Schema = z
  .object({
    APP_URL: httpUrl.default('http://localhost:3000'),
    API_URL: httpUrl.default('http://localhost:3100'),
    OIDC_ISSUER: httpUrl,
    OIDC_CLIENT_ID: z.string().min(1).default('gps-web'),
    // Session cookie-г шифрлэх түлхүүр (≥ 32 тэмдэгт). Production-д нууцын сангаас.
    SESSION_SECRET: z.string().min(32),
    API_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(10_000),
    OIDC_TIMEOUT_MS: z.coerce.number().int().min(100).max(60_000).default(5_000),
  })
  .refine((e) => e.OIDC_ISSUER.startsWith('https://') || isLocal(e.OIDC_ISSUER), {
    error: 'OIDC_ISSUER нь https эсвэл localhost байх ёстой',
    path: ['OIDC_ISSUER'],
  });

export type ServerEnv = z.infer<typeof Schema>;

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
  return r.data;
}

let cached: ServerEnv | undefined;
export function serverEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}

/** https дээр ажиллах үед cookie Secure байна (local http-д биш). */
export const isSecureApp = (env: ServerEnv): boolean => env.APP_URL.startsWith('https://');
export const isLocalIssuer = (env: ServerEnv): boolean => isLocal(env.OIDC_ISSUER);
