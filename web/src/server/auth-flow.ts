// Нэвтрэлтийн урсгал (code + PKCE S256, state, nonce). Ажилтан (`/auth/*`), жолооч (`/m/auth/*`), суурилуулагч (`/m/install/auth/*`) ижил кодоор, тусдаа realm,
// cookie-гоор (`env.realm`).
import 'server-only';
import { randomBytes } from 'node:crypto';
import * as oidc from 'openid-client';
import { NextResponse, type NextRequest } from 'next/server';
import { LANG_COOKIE, LANG_MAX_AGE_SEC, type Language, LANGUAGES, parseLanguage } from '@/i18n/t';
import { DISTANCE_UNITS, type Units, UNITS_COOKIE, UNITS_MAX_AGE_SEC, unitsCookie, VOLUME_UNITS } from '@/ui/units';
import { ZONE_COOKIE, ZONE_MAX_AGE_SEC, zoneCookie, type Zones } from '@/ui/zone';
import { z } from 'zod';
import { isSecureApp, type ServerEnv } from './env';
import { callbackUrl, oidcConfig, sessionFromTokens } from './oidc';
import { authTxCookie, clearedAuthTxCookie, readAuthTx, safeReturnTo, sessionCookie } from './session';

/** Нэвтэрч чадаагүйг хүн ойлгох хуудсаар: ажилтанд `/auth/failed`, аппад өөрийн нэвтрэх дэлгэц. */
function failed(env: ServerEnv, to: string | null, reason?: 'server'): Response {
  const url = new URL(env.realm.kind === 'staff' ? '/auth/failed' : `${env.realm.base}/login?failed=1`, env.APP_URL);
  if (env.realm.kind === 'staff') {
    if (reason) url.searchParams.set('reason', reason);
    if (to) url.searchParams.set('to', safeReturnTo(to, env.realm));
  }
  const res = NextResponse.redirect(url, 303);
  res.headers.set('cache-control', 'no-store');
  return res;
}

/** Өөрөө нэг удаа дахин эхэлсэн нэвтрэлтийн `state`. Cookie хаалттай хөтчид ч үлдэх тул төгсгөлгүй эргэлдэхгүй. */
const AGAIN = 'again.';

const LOGIN_HINT = /^[0-9a-z._-]{3,64}$/;

/** `?to=/map` → Keycloak-ийн нэвтрэх хуудас. `&setup=mfa` — баталгаажуулах апп холбуулаад буцна; болиход ч буцна. */
export async function startLogin(env: ServerEnv, req: NextRequest): Promise<Response> {
  const hint = req.nextUrl.searchParams.get('login');
  let config: oidc.Configuration;
  try {
    config = await oidcConfig(env);
  } catch (err) {
    console.error('Keycloak discovery амжилтгүй:', err);
    return failed(env, req.nextUrl.searchParams.get('to'), 'server');
  }
  const verifier = oidc.randomPKCECodeVerifier();
  const state = (req.nextUrl.searchParams.has('again') ? AGAIN : '') + oidc.randomState();
  const nonce = oidc.randomNonce();
  const url = oidc.buildAuthorizationUrl(config, {
    redirect_uri: callbackUrl(env),
    scope: env.realm.kind === 'staff' ? 'openid email' : 'openid',
    code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
    code_challenge_method: 'S256',
    state,
    nonce,
    // Заагаагүй бол Keycloak хөтчийн хэлийг дагана. Ажилтны нэвтрэх хуудас одоогоор зөвхөн монгол.
    ...(env.realm.kind === 'staff'
      ? {}
      : { ui_locales: parseLanguage(req.nextUrl.searchParams.get('lang') ?? undefined) }),
    ...(hint && LOGIN_HINT.test(hint) ? { login_hint: hint } : {}),
    ...(env.realm.kind === 'staff' && req.nextUrl.searchParams.get('setup') === 'mfa'
      ? { kc_action: 'CONFIGURE_TOTP' }
      : {}),
  });
  const res = NextResponse.redirect(url, 302);
  const c = await authTxCookie(env, {
    verifier,
    state,
    nonce,
    returnTo: safeReturnTo(req.nextUrl.searchParams.get('to'), env.realm),
  });
  res.cookies.set(c.name, c.value, c.options);
  res.headers.set('cache-control', 'no-store');
  return res;
}

const ME_TIMEOUT_MS = 3_000;
const Preferences = z.object({
  preferences: z.object({
    timezone: z.string().min(1),
    organization_timezone: z.string().min(1),
    // Хуучин API-д байхгүй.
    language: z.enum(LANGUAGES).default('mn'),
    distance_unit: z.enum(DISTANCE_UNITS).default('km'),
    volume_unit: z.enum(VOLUME_UNITS).default('l'),
  }),
});
/** Эхний хуудас зөв цагаар гарахын тулд; бүтэхгүй бол `null` — нэвтрэлтийг саатуулахгүй, хуудас өөрөө асууна. */
export async function loadPreferences(
  env: ServerEnv,
  token: string,
  fetchFn: typeof fetch = fetch,
): Promise<{ zones: Zones; language: Language; units: Units } | null> {
  try {
    const res = await fetchFn(`${env.API_URL}/v1/me`, {
      headers: { accept: 'application/json', authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(ME_TIMEOUT_MS),
      cache: 'no-store',
      redirect: 'manual',
    });
    const me = Preferences.safeParse(res.ok ? await res.json() : null);
    return me.success
      ? {
          zones: { user: me.data.preferences.timezone, tenant: me.data.preferences.organization_timezone },
          language: me.data.preferences.language,
          units: { distance: me.data.preferences.distance_unit, volume: me.data.preferences.volume_unit },
        }
      : null;
  } catch (err) {
    console.error('Хэрэглэгчийн тохиргоо уншигдсангүй:', err);
    return null;
  }
}

/** Хөтчийг таних санамсаргүй танигч: танихгүй хөтчөөс нэвтрэхэд API эзэнд нь и-мэйл илгээнэ. Гарахад үлдэнэ. */
export const DEVICE_COOKIE = 'nomada_device';
/** Хөтчүүдийн зөвшөөрдөг дээд хугацаа; нэвтрэх бүрд сунгана. */
const DEVICE_MAX_AGE_SEC = 400 * 86_400;
export const deviceId = (cookie: string | undefined): string =>
  cookie && /^[A-Za-z0-9_-]{43}$/.test(cookie) ? cookie : randomBytes(32).toString('base64url');

/** Нэвтэрсэн төхөөрөмжийн жагсаалтад хөтчийн нэр гаргана. Бүтэхгүй бол тэр хуудас нэрийг нь өөрөө нөхнө. */
export async function recordDevice(
  env: ServerEnv,
  token: string,
  userAgent: string | null,
  device: string,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  // User-Agent-гүй нэвтрэлт ч бүртгэгдэнэ: эс бөгөөс и-мэйлээс ингэж зайлсхийнэ.
  const name = userAgent?.trim().slice(0, 1_000) || '-';
  try {
    const res = await fetchFn(`${env.API_URL}/v1/me/sessions/current`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ user_agent: name, device_id: device }),
      signal: AbortSignal.timeout(ME_TIMEOUT_MS),
      cache: 'no-store',
      redirect: 'manual',
    });
    if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
  } catch (err) {
    console.error('Төхөөрөмж бүртгэгдсэнгүй:', err);
  }
}

/** `?code=…&state=…` → token солилцоо → session cookie → буцах хаяг руу. */
export async function finishLogin(env: ServerEnv, req: NextRequest): Promise<Response> {
  const tx = await readAuthTx(env, req.cookies.get(env.realm.txCookie)?.value);
  const query = req.nextUrl.searchParams;
  // Нэвтрэх хуудас удаан нээлттэй байсан, хуучин таб дахин ачаалагдсан, хоёр табаар нэвтэрсэн: ирсэн кодыг ашиглахгүй, шинээр
  // эхлүүлнэ. Keycloak-д аль хэдийн нэвтэрсэн тул нууц үг дахин асуухгүй. Нэг удаа л: дараагийнхад нь хуудсаар хэлнэ.
  const restart = (): Response => {
    if (env.realm.kind !== 'staff' || query.get('state')?.startsWith(AGAIN)) return failed(env, tx?.returnTo ?? null);
    const url = new URL('/auth/login?again=1', env.APP_URL);
    if (tx) url.searchParams.set('to', tx.returnTo);
    const res = NextResponse.redirect(url, 303);
    res.headers.set('cache-control', 'no-store');
    return res;
  };
  if (!tx || query.get('state') !== tx.state || !query.has('code')) return restart();

  // Proxy-гийн ард `req.url` дотоод хаяг байж болох тул APP_URL дээр сэргээнэ (redirect_uri-тай яг таарна).
  const current = new URL(req.nextUrl.pathname + req.nextUrl.search, env.APP_URL);
  let session;
  try {
    const tokens = await oidc.authorizationCodeGrant(await oidcConfig(env), current, {
      pkceCodeVerifier: tx.verifier,
      expectedState: tx.state,
      expectedNonce: tx.nonce,
      idTokenExpected: true,
    });
    session = sessionFromTokens(env, tokens);
  } catch (err) {
    console.error('Нэвтрэлт амжилтгүй:', err);
    // Кодын хугацаа дууссан, аль хэдийн ашигласан.
    return err instanceof oidc.ResponseBodyError ? restart() : failed(env, tx.returnTo);
  }

  const res = NextResponse.redirect(new URL(tx.returnTo, env.APP_URL), 303);
  const s = await sessionCookie(env, session);
  const cleared = clearedAuthTxCookie(env);
  res.cookies.set(s.name, s.value, s.options);
  res.cookies.set(cleared.name, cleared.value, cleared.options);
  // Админ вэбийн ажилтан (энэ файлыг хуваалцдаг) байгууллагагүй, жолоочийн апп өөрийн замтай.
  if (env.realm.kind === 'staff' && !env.realm.tenantless) {
    const device = deviceId(req.cookies.get(DEVICE_COOKIE)?.value);
    const [mine] = await Promise.all([
      loadPreferences(env, session.at),
      recordDevice(env, session.at, req.headers.get('user-agent'), device),
    ]);
    res.cookies.set(DEVICE_COOKIE, device, {
      httpOnly: true,
      secure: isSecureApp(env),
      sameSite: 'lax',
      path: '/auth',
      maxAge: DEVICE_MAX_AGE_SEC,
    });
    // Уншигдаагүй бол өмнөх хүнийхийг арилгана. Нууц биш, хуудасны код уншина.
    res.cookies.set(ZONE_COOKIE, mine ? zoneCookie(mine.zones) : '', {
      secure: isSecureApp(env),
      sameSite: 'lax',
      path: '/',
      maxAge: mine ? ZONE_MAX_AGE_SEC : 0,
    });
    res.cookies.set(UNITS_COOKIE, mine ? unitsCookie(mine.units) : '', {
      secure: isSecureApp(env),
      sameSite: 'lax',
      path: '/',
      maxAge: mine ? UNITS_MAX_AGE_SEC : 0,
    });
    res.cookies.set(LANG_COOKIE, mine?.language ?? '', {
      secure: isSecureApp(env),
      sameSite: 'lax',
      path: '/',
      maxAge: mine ? LANG_MAX_AGE_SEC : 0,
    });
  }
  res.headers.set('cache-control', 'no-store');
  return res;
}
