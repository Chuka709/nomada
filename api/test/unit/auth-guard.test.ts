// Харилцагчийн API-ийн хаалга (docs/05): хэн, аль endpoint-д, ямар кодоор татгалзагдахыг шийддэг хэсэг. SQL нь энд хуурамч: түүнийг
// жинхэнэ сантай auth, api-key, support-view, installer-ийн integration тест шалгана.
import { type ExecutionContext, HttpException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it, vi } from 'vitest';
import { NeedsModule } from '../../src/access/modules';
import { AllowApiKey, hashApiKey, newApiKey, reads } from '../../src/auth/api-key';
import { AuthGuard, NO_TENANT } from '../../src/auth/auth.guard';
import type { KeyUsage } from '../../src/auth/key-usage';
import { AllowInactiveTenant, type AuthRequest, ForDriver, ForInstaller, Public, SupportView } from '../../src/auth/principal';
import type { RateLimiter, RateResult } from '../../src/auth/rate-limiter';
import { InvalidTokenError, type TokenVerifier, TokenVerifierUnavailableError } from '../../src/auth/token-verifier';
import { actorScope, currentActor } from '../../src/common/actor';
import type { DatabaseService } from '../../src/db/database.service';
import { newInvite } from '../../src/driver-app/invite';

const T = '019b76e9-ea40-7ea1-8569-05cf5691a602';
const noop = (): void => { /* зөвхөн тэмдэглэгээ */ };

class Sample {
  @Public() open(): void { noop(); }
  plain(): void { noop(); }
  @AllowInactiveTenant() always(): void { noop(); }
  @NeedsModule('alerts') alerts(): void { noop(); }
  @ForDriver() driver(): void { noop(); }
  @ForInstaller() installer(): void { noop(); }
  @SupportView() viewed(): void { noop(); }
  @AllowApiKey('units:read', reads('units')) key(): void { noop(); }
  @AllowApiKey('tracks:read', reads('tracks')) heavyKey(): void { noop(); }
  @AllowApiKey('units:read', reads('units')) @NeedsModule('alerts') keyAlerts(): void { noop(); }
}
@Public()
class OpenClass { any(): void { noop(); } }
@NeedsModule('reports')
class ModuleClass { any(): void { noop(); } }

const user = {
  id: 'u1', email: 'a@b.test', driver_id: null as string | null, display_name: 'Бат', unit_access: 'groups', role_id: 'r1', role_name: 'Диспетчер', builtin: null,
  permissions: ['positions.view', 'байхгүй.эрх'], modules: ['alerts', 'хассан'], flags: ['languages', 'хассан'], tenant_status: 'active', touch: false, revoked: false,
};
const apiKey = {
  id: 'k1', name: 'ERP', scopes: ['units:read', 'tracks:read'], unit_access: 'all', ip_ok: true, touch: false, tenant_status: 'active',
  modules: ['integration', 'хассан'], flags: ['languages', 'хассан'],
};
const view = { id: 'v1', user_id: 'u1', staff_name: 'Сараа', expires_at: new Date('2027-01-01T00:00:00Z') };

interface Setup {
  on?: keyof Sample;
  target?: { cls: abstract new () => unknown; handler: unknown };
  headers?: AuthRequest['headers'];
  ip?: string;
  query?: unknown;
  rows?: { user?: object | null; key?: object | null; view?: object | null; installer?: object | null };
  /** Token-ийг гаргасан realm. */
  realm?: 'staff' | 'driver' | 'installer';
  verify?: () => Promise<never>;
  rate?: Partial<RateResult>;
  /** Жолооч, суурилуулагчийн realm тохируулаагүй. */
  staffOnly?: boolean;
}

/** Хүсэлт бүр өөрийн actorScope-той (main.ts-ийн middleware шиг). */
const enter = (s: Setup = {}): ReturnType<typeof run> =>
  new Promise((resolve, reject) => { actorScope(() => { run(s).then(resolve, reject); }); });

async function run(s: Setup) {
  const queries: { tenant: string; sql: string; params: unknown[] }[] = [];
  const rowsFor = (sql: string): unknown[] => {
    const row = sql.startsWith('UPDATE') ? null
      : sql.includes('app.support_view(') ? s.rows?.view
      : sql.includes('app.installer_by_subject(') ? s.rows?.installer
      : sql.includes('FROM api_keys k JOIN') ? s.rows?.key
      : s.rows?.user === undefined ? user : s.rows.user;
    return row ? [row] : [];
  };
  const db = {
    withTenant: (tenant: string, fn: (tx: unknown) => unknown) =>
      Promise.resolve(fn({ query: (sql: string, params: unknown[]) => { queries.push({ tenant, sql, params }); return Promise.resolve(rowsFor(sql)); } })),
  } as unknown as DatabaseService;
  const realm = s.realm ?? 'staff';
  const verifier = (of: string): TokenVerifier => ({
    issued: () => realm === of,
    verify: s.verify ?? (() => Promise.resolve({ tenantId: T, sub: `${of}-sub`, sessionId: 'session-1' })),
    verifyTenantless: s.verify ?? (() => Promise.resolve({ sub: `${of}-sub` })),
  }) as unknown as TokenVerifier;
  const hit = vi.fn(() => Promise.resolve({ allowed: true, limit: 100, remaining: 99, resetS: 7, ...s.rate }));
  const track = vi.fn();
  const sent: Record<string, string> = {};
  const req: AuthRequest = { headers: s.headers ?? { authorization: 'Bearer a.b.c' }, ip: s.ip ?? '10.0.0.1', query: s.query };
  const cls = s.target?.cls ?? Sample;
  const ctx = {
    getHandler: () => s.target?.handler ?? Reflect.get(Sample.prototype, s.on ?? 'plain'),
    getClass: () => cls,
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ raw: 'raw', header: (k: string, v: string) => { sent[k] = v; } }) }),
  } as unknown as ExecutionContext;
  const guard = new AuthGuard(
    new Reflector(), verifier('staff'), db, { hit } as unknown as RateLimiter, { track } as unknown as KeyUsage,
    s.staffOnly ? null : verifier('driver'), s.staffOnly ? null : verifier('installer'),
  );
  let status = 200;
  let code: string | undefined;
  let error: unknown;
  try {
    expect(await guard.canActivate(ctx)).toBe(true);
  } catch (e) {
    error = e;
    if (!(e instanceof HttpException)) throw e;
    status = e.getStatus();
    code = (e.getResponse() as { code?: string }).code;
  }
  return { status, code, error, req, sent, queries, hit, track, actor: JSON.parse(currentActor() ?? 'null') as unknown };
}
const denied = async (s: Setup): Promise<[number, string | undefined]> => {
  const r = await enter(s);
  // Татгалзсан хүсэлтэд хэн болохыг хэзээ ч бөглөхгүй.
  if (r.code !== 'module_not_enabled' && !r.code?.startsWith('tenant_')) expect(r.req.principal).toBeUndefined();
  return [r.status, r.code];
};

describe('token', () => {
  it('@Public endpoint, class-т token хэрэггүй, сан руу хандахгүй', async () => {
    const r = await enter({ on: 'open', headers: {} });
    expect(r.status).toBe(200);
    expect(r.queries).toEqual([]);
    const any: unknown = Reflect.get(OpenClass.prototype, 'any');
    expect((await enter({ target: { cls: OpenClass, handler: any }, headers: {} })).status).toBe(200);
  });

  it.each([
    undefined, '', 'Bearer', 'Bearer a.b', 'Bearer a.b.c.d', 'Basic a.b.c', 'Bearer  a.b.c', 'xBearer a.b.c', 'Bearer a.b.c ', 'Bearer .b.c', 'Bearer a..c', 'Bearer a.b.',
  ])('хэлбэр буруу (%s) → 401, шалтгаангүй WWW-Authenticate', async (authorization) => {
    const r = await enter({ headers: { authorization } });
    expect(r.status).toBe(401);
    expect(r.sent).toEqual({ 'WWW-Authenticate': 'Bearer realm="gps"' });
    expect(r.queries).toEqual([]);
  });

  it('scheme-ийн том, жижиг үсэг ялгахгүй; олон тэмдэгттэй хэсэг', async () => {
    expect((await enter({ headers: { authorization: 'bEaReR aA0-_.bB1-_.cC2-_' } })).status).toBe(200);
  });

  it('хүчингүй token → 401 invalid_token; JWKS хүрэхгүй → 503; бусад алдааг нуухгүй', async () => {
    const bad = await enter({ verify: () => Promise.reject(new InvalidTokenError('exp')) });
    expect([bad.status, bad.sent['WWW-Authenticate']]).toEqual([401, 'Bearer realm="gps", error="invalid_token"']);
    expect((await enter({ verify: () => Promise.reject(new TokenVerifierUnavailableError()) })).status).toBe(503);
    await expect(enter({ verify: () => Promise.reject(new TypeError('программын алдаа')) })).rejects.toThrow('программын алдаа');
  });
});

describe('ажилтан', () => {
  it('principal: каталогоос гадуурх эрх, модуль, flag хасагдана', async () => {
    const r = await enter();
    expect(r.req.principal).toEqual({
      tenantId: T, userId: 'u1', sub: 'staff-sub', email: 'a@b.test', displayName: 'Бат', role: { id: 'r1', name: 'Диспетчер', builtin: null },
      unitAccess: 'groups', permissions: ['positions.view'], modules: ['alerts'], flags: ['languages'], tenantStatus: 'active', sessionId: 'session-1',
    });
    expect(r.queries.map((q) => [q.tenant, q.params])).toEqual([[T, [T, 'staff-sub', 'staff', 'session-1']]]);
    expect(r.actor).toEqual({ kind: 'user', id: 'u1', name: 'Бат' });
  });

  it('хувилбарын цагираг (ADR-0041): зөвхөн вэбийн ажилтанд, байгууллагынх нь тохиргоогоор', async () => {
    expect((await enter()).sent).toEqual({ 'X-Nomada-Ring': 'stable' });
    expect((await enter({ rows: { user: { ...user, flags: ['early_release'] } } })).sent).toEqual({ 'X-Nomada-Ring': 'early' });
    expect((await enter({ rows: { user: null } })).sent).toEqual({});
  });

  it('имэйлгүй бол хоосон мөр; нэргүй бол бүртгэлд имэйл', async () => {
    expect((await enter({ rows: { user: { ...user, display_name: '' } } })).actor).toEqual({ kind: 'user', id: 'u1', name: 'a@b.test' });
    expect((await enter({ rows: { user: { ...user, email: null } } })).req.principal?.email).toBe('');
  });

  it('идэвхтэй хэрэглэгч биш → 403; гаргасан төхөөрөмж → 401 invalid_token', async () => {
    expect(await denied({ rows: { user: null } })).toEqual([403, undefined]);
    const r = await enter({ rows: { user: { ...user, revoked: true, touch: true } } });
    expect([r.status, r.sent['WWW-Authenticate']]).toEqual([401, 'Bearer realm="gps", error="invalid_token"']);
    expect(r.queries).toHaveLength(1);
  });

  it('«сүүлд орсон»-ыг хугацаа болсон үед л бичнэ', async () => {
    const r = await enter({ rows: { user: { ...user, touch: true } } });
    expect(r.queries.slice(1).map((q) => [q.sql.startsWith('UPDATE users SET last_seen_at'), q.params])).toEqual([[true, [T, 'u1']]]);
  });

  it('байгууллага хаалттай: 402, 403; танихгүй төлөв → 403; тэмдэглэсэн endpoint нээлттэй', async () => {
    const as = (tenant_status: string, on: keyof Sample = 'plain'): Setup => ({ on, rows: { user: { ...user, tenant_status } } });
    expect(await denied(as('soft_blocked'))).toEqual([402, 'tenant_soft_blocked']);
    expect(await denied(as('suspended'))).toEqual([403, 'tenant_suspended']);
    expect(await denied(as('шинэ төлөв'))).toEqual([403, 'tenant_suspended']);
    const open = await enter(as('suspended', 'always'));
    expect([open.status, open.req.principal?.tenantStatus]).toEqual([200, 'suspended']);
  });

  it('модуль: endpoint, class дээрх тэмдэглэгээ', async () => {
    expect((await enter({ on: 'alerts' })).status).toBe(200);
    expect(await denied({ on: 'alerts', rows: { user: { ...user, modules: [] } } })).toEqual([403, 'module_not_enabled']);
    const handler: unknown = Reflect.get(ModuleClass.prototype, 'any');
    expect(await denied({ target: { cls: ModuleClass, handler } })).toEqual([403, 'module_not_enabled']);
  });
});

describe('жолооч', () => {
  const driver = { ...user, driver_id: 'd1' };
  it('зөвхөн өөрийн endpoint-д, өөрийн realm-ээр', async () => {
    const r = await enter({ realm: 'driver', on: 'driver', rows: { user: driver } });
    expect(r.req.principal).toMatchObject({ sub: 'driver-sub', driverId: 'd1' });
    expect(r.queries[0]?.params).toEqual([T, 'driver-sub', 'driver', 'session-1']);
    expect(await denied({ realm: 'driver', rows: { user: driver } })).toEqual([403, 'driver_not_supported']);
    expect(await denied({ on: 'driver' })).toEqual([403, 'driver_only']);
    // Realm тохируулаагүй бол жолоочийн token ажилтны verifier-ээр шалгагдана: жолоочийн endpoint нээгдэхгүй.
    expect(await denied({ realm: 'driver', on: 'driver', staffOnly: true, rows: { user: driver } })).toEqual([403, 'driver_only']);
  });
  it('жолоочийн мөргүй (хассан) бол 403', async () => {
    expect(await denied({ realm: 'driver', on: 'driver' })).toEqual([403, undefined]);
  });
});

describe('суурилуулагч', () => {
  const installer = { id: 'i1', login: '99112233', consentVersion: null, consentAt: null };
  it('зөвхөн өөрийн endpoint-д; principal үүсэхгүй', async () => {
    const r = await enter({ realm: 'installer', on: 'installer', rows: { installer } });
    expect([r.status, r.req.installer, r.req.principal]).toEqual([200, installer, undefined]);
    expect(r.queries.map((q) => [q.tenant, q.params])).toEqual([[NO_TENANT, ['installer-sub']]]);
    expect(r.actor).toEqual({ kind: 'installer', id: 'i1' });
    expect(await denied({ realm: 'installer', rows: { installer } })).toEqual([403, 'installer_not_supported']);
    expect(await denied({ on: 'installer' })).toEqual([403, 'installer_only']);
    expect(await denied({ realm: 'installer', on: 'installer' })).toEqual([403, undefined]);
  });
  it('хүчингүй token → 401', async () => {
    expect((await enter({ realm: 'installer', on: 'installer', verify: () => Promise.reject(new InvalidTokenError('exp')) })).status).toBe(401);
  });
});

describe('дэмжлэгийн харах горим (ADR-0030)', () => {
  const { token, hash } = newInvite(T, 'sup');
  const headers = { authorization: `Bearer ${token}` };
  it('хэрэглэгчийн эрхээр, зөвхөн тэмдэглэсэн endpoint-д', async () => {
    const r = await enter({ on: 'viewed', headers, rows: { view } });
    expect(r.req.principal).toMatchObject({
      tenantId: T, userId: 'u1', sub: 'support-view:v1', permissions: ['positions.view'], unitAccess: 'groups',
      supportView: { id: 'v1', staffName: 'Сараа', expiresAt: view.expires_at },
    });
    expect(r.actor).toEqual({ kind: 'support', id: 'v1', name: 'Сараа' });
    expect(r.queries.map((q) => [q.tenant, q.params])).toEqual([[T, [hash]], [T, [T, 'u1', 'staff', null]]]);
    expect(await denied({ headers, rows: { view } })).toEqual([403, 'support_view_readonly']);
  });
  it('дууссан горим, хаасан хэрэглэгч, өөр төрлийн холбоос → 401', async () => {
    for (const s of [{ headers }, { headers, rows: { view, user: null } }, { headers: { authorization: `Bearer ${newInvite(T, 'spl').token}` }, rows: { view } }]) {
      const r = await enter({ on: 'viewed', ...s });
      expect(r.status).toBe(401);
      expect(r.req.principal).toBeUndefined();
    }
  });
  it('хаагдсан байгууллага, унтарсан модуль хэрэглэгчийнхтэй адил', async () => {
    expect(await denied({ on: 'viewed', headers, rows: { view, user: { ...user, tenant_status: 'suspended' } } })).toEqual([403, 'tenant_suspended']);
  });
});

describe('API түлхүүр', () => {
  const { key } = newApiKey(T);
  const headers = { 'x-api-key': key };
  const as = (over: object = {}, on: keyof Sample = 'key'): Setup => ({ on, headers, rows: { key: { ...apiKey, ...over } } });

  it('principal: зөвхөн endpoint-ийн scope-ийн эрх', async () => {
    const r = await enter({ ...as(), ip: '::ffff:192.0.2.7' });
    expect(r.req.principal).toEqual({
      tenantId: T, userId: 'k1', sub: 'api-key:k1', email: '', displayName: 'ERP', role: { id: 'k1', name: 'API', builtin: null }, unitAccess: 'all',
      permissions: ['positions.view'], modules: ['integration'], flags: ['languages'], tenantStatus: 'active', apiKey: { id: 'k1', name: 'ERP', scopes: ['units:read', 'tracks:read'] },
    });
    expect(r.queries.map((q) => [q.tenant, q.params])).toEqual([[T, [T, hashApiKey(key), '192.0.2.7']]]);
    expect(r.actor).toEqual({ kind: 'api_key', id: 'k1', name: 'ERP' });
    expect(r.track).toHaveBeenCalledWith('raw', T, 'k1');
    expect(r.hit).toHaveBeenCalledWith(T, 'k1', false);
    expect(r.sent).toEqual({ 'RateLimit-Limit': '100', 'RateLimit-Remaining': '99', 'RateLimit-Reset': '7' });
  });

  it.each([['fe80::1%eth0', 'fe80::1'], ['::ffff:abcd', '::ffff:abcd'], ['2001:db8::1', '2001:db8::1']])('IP %s → %s', async (ip, clean) => {
    expect((await enter({ ...as(), ip })).queries[0]?.params[2]).toBe(clean);
  });

  it('хэлбэр буруу, давхардсан header, token-той хамт, олдоогүй түлхүүр → 401', async () => {
    for (const h of [{ 'x-api-key': 'nmd_x' }, { 'x-api-key': '' }, { 'x-api-key': [key, key] }, { ...headers, authorization: 'Bearer a.b.c' }]) {
      const r = await enter({ ...as(), headers: h });
      expect([r.status, r.queries.length]).toEqual([401, 0]);
    }
    const unknown = await enter({ on: 'key', headers });
    expect([unknown.status, unknown.track.mock.calls.length]).toEqual([401, 0]);
  });

  it('татгалзах шалтгаан бүр өөрийн кодтой', async () => {
    expect(await denied(as({ ip_ok: false }))).toEqual([403, 'api_key_ip']);
    expect(await denied(as({}, 'plain'))).toEqual([403, 'api_key_not_supported']);
    expect(await denied(as({ scopes: ['tracks:read'] }))).toEqual([403, 'api_key_scope']);
    expect(await denied(as({ tenant_status: 'soft_blocked' }))).toEqual([402, 'tenant_soft_blocked']);
    expect(await denied(as({ modules: ['alerts'] }))).toEqual([403, 'module_not_enabled']);
    expect(await denied(as({}, 'keyAlerts'))).toEqual([403, 'module_not_enabled']);
    expect((await enter(as({ modules: ['integration', 'alerts'] }, 'keyAlerts'))).status).toBe(200);
  });

  it('хурдны хязгаар: хүнд scope тусдаа, хэтэрвэл 429 + Retry-After, ашиглалтын мөр бичихгүй', async () => {
    expect((await enter(as({}, 'heavyKey'))).hit).toHaveBeenCalledWith(T, 'k1', true);
    expect((await enter(as({}, 'plain'))).hit).toHaveBeenCalledWith(T, 'k1', false);
    expect((await enter({ ...as(), query: { address: 'true' } })).hit).toHaveBeenCalledWith(T, 'k1', true);
    expect((await enter({ ...as(), query: { address: 'false' } })).hit).toHaveBeenCalledWith(T, 'k1', false);
    const r = await enter({ ...as({ touch: true }), rate: { allowed: false, remaining: 0 } });
    expect([r.status, r.sent['Retry-After'], r.queries.length]).toEqual([429, '7', 1]);
  });

  it('сүүлд ашигласныг хугацаа болсон үед л бичнэ', async () => {
    const r = await enter(as({ touch: true }));
    expect(r.queries.slice(1).map((q) => [q.sql.startsWith('UPDATE api_keys'), q.params])).toEqual([[true, [T, 'k1', '10.0.0.1']]]);
  });
});
