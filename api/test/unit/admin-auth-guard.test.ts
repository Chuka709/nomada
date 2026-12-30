// Админ API анхдагчаар хаалттай: эрхээ заагаагүй endpoint хэнд ч нээгдэхгүй (docs/05 API5).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ExecutionContext, ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { AdminAuthGuard, AnyStaff, RequireStaff, type StaffPrincipal } from '../../src/admin/admin-auth.guard';
import { permissionsOf } from '../../src/admin/staff-roles';
import { Public } from '../../src/auth/principal';
import { InvalidTokenError, type TokenVerifier, TokenVerifierUnavailableError } from '../../src/auth/token-verifier';
import type { PlatformDbService } from '../../src/db/platform-db.service';

class Sample {
  @RequireStaff('tenants.purge')
  purge(): void { /* зөвхөн тэмдэглэгээ */ }
  @RequireStaff('tenants.view')
  view(): void { /* зөвхөн тэмдэглэгээ */ }
  @Public()
  open(): void { /* зөвхөн тэмдэглэгээ */ }
  @AnyStaff()
  me(): void { /* зөвхөн тэмдэглэгээ */ }
  forgotten(): void { /* тэмдэглэгээгүй */ }
}

interface Over {
  authorization?: string | undefined;
  verify?: () => Promise<{ sub: string }>;
  rows?: object[];
}
async function attempt(method: keyof Sample, role: string, over: Over = {}) {
  const verifier = { verifyTenantless: over.verify ?? (() => Promise.resolve({ sub: 's' })) } as unknown as TokenVerifier;
  const row = { id: '1', email: 'a@b.test', display_name: 'A', role };
  const asked: unknown[] = [];
  const db = { query: (_: string, params: unknown[]) => { asked.push(params); return Promise.resolve(over.rows ?? [row]); } } as unknown as PlatformDbService;
  const req: { headers: object; staff?: StaffPrincipal } = { headers: { authorization: 'authorization' in over ? over.authorization : 'Bearer a.b.c' } };
  const sent: Record<string, string> = {};
  const ctx = {
    getHandler: () => Reflect.get(Sample.prototype, method) as unknown,
    getClass: () => Sample,
    switchToHttp: () => ({ getRequest: () => req, getResponse: () => ({ header: (k: string, v: string) => { sent[k] = v; } }) }),
  } as unknown as ExecutionContext;
  const result = new AdminAuthGuard(new Reflector(), verifier, db).canActivate(ctx);
  return { ok: await result.catch((e: unknown) => e), req, sent, asked };
}
async function enter(method: keyof Sample, role: string): Promise<true> {
  const { ok } = await attempt(method, role);
  if (ok !== true) throw ok as Error;
  return ok;
}

describe('token', () => {
  it('нэвтэрсэн ажилтны мэдээлэл, үүргийн эрх', async () => {
    const r = await attempt('view', 'support', { authorization: 'bEARER aA0-_.bB1.cC2' });
    expect(r.ok).toBe(true);
    expect(r.req.staff).toEqual({ staffId: '1', sub: 's', email: 'a@b.test', displayName: 'A', role: 'support', permissions: permissionsOf('support') });
    expect(r.asked).toEqual([['s']]);
  });

  it.each([undefined, '', 'Bearer a.b', 'Basic a.b.c', 'xBearer a.b.c', 'Bearer a.b.c x'])('token алга, хэлбэр буруу (%s) → 401', async (authorization) => {
    const r = await attempt('view', 'support', { authorization });
    expect(r.ok).toBeInstanceOf(UnauthorizedException);
    expect(r.sent).toEqual({ 'WWW-Authenticate': 'Bearer realm="nomada-staff"' });
    expect(r.asked).toEqual([]);
  });

  it('хүчингүй token → 401 invalid_token; JWKS хүрэхгүй → 503; бусад алдааг нуухгүй', async () => {
    const bad = await attempt('view', 'support', { verify: () => Promise.reject(new InvalidTokenError('exp')) });
    expect(bad.ok).toBeInstanceOf(UnauthorizedException);
    expect(bad.sent['WWW-Authenticate']).toBe('Bearer realm="nomada-staff", error="invalid_token"');
    expect((await attempt('view', 'support', { verify: () => Promise.reject(new TokenVerifierUnavailableError()) })).ok).toBeInstanceOf(ServiceUnavailableException);
    expect((await attempt('view', 'support', { verify: () => Promise.reject(new TypeError('программын алдаа')) })).ok).toBeInstanceOf(TypeError);
  });

  it('идэвхтэй ажилтан биш, танихгүй үүрэг → 403; хэн болохыг бөглөхгүй', async () => {
    for (const r of [await attempt('me', 'support', { rows: [] }), await attempt('me', 'шинэ үүрэг'), await attempt('purge', 'support')]) {
      expect(r.ok).toBeInstanceOf(ForbiddenException);
      expect(r.req.staff).toBeUndefined();
    }
  });

  it('@Public endpoint token шаардахгүй', async () => {
    const r = await attempt('open', '', { authorization: undefined });
    expect([r.ok, r.asked]).toEqual([true, []]);
  });
});

describe('ажилтны эрх', () => {
  it('эрхтэй бол нэвтэрнэ, эрхгүй бол 403', async () => {
    await expect(enter('view', 'support')).resolves.toBe(true);
    await expect(enter('purge', 'support')).rejects.toThrow(ForbiddenException);
    await expect(enter('me', 'installer')).resolves.toBe(true);
  });

  it('эрхээ заагаагүй endpoint → super_admin-д ч 403', async () => {
    await expect(enter('forgotten', 'super_admin')).rejects.toThrow(ForbiddenException);
  });

  it('@AnyStaff зөвхөн өөрийн мэдээлэлд', () => {
    const dir = join(__dirname, '../../src/admin');
    const users = readdirSync(dir).filter((f) => /@AnyStaff\(\)/.test(readFileSync(join(dir, f), 'utf8')));
    expect(users).toEqual(['admin.module.ts']);
  });
});
