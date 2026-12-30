// Админ API анхдагчаар хаалттай: эрхээ заагаагүй endpoint хэнд ч нээгдэхгүй (docs/05 API5).
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import { AdminAuthGuard, AnyStaff, RequireStaff } from '../../src/admin/admin-auth.guard';
import type { TokenVerifier } from '../../src/auth/token-verifier';
import type { PlatformDbService } from '../../src/db/platform-db.service';

class Sample {
  @RequireStaff('tenants.purge')
  purge(): void { /* зөвхөн тэмдэглэгээ */ }
  @RequireStaff('tenants.view')
  view(): void { /* зөвхөн тэмдэглэгээ */ }
  @AnyStaff()
  me(): void { /* зөвхөн тэмдэглэгээ */ }
  forgotten(): void { /* тэмдэглэгээгүй */ }
}

function enter(method: keyof Sample, role: string): Promise<boolean> {
  const verifier = { verifyTenantless: () => Promise.resolve({ sub: 's' }) } as unknown as TokenVerifier;
  const row = { id: '1', email: 'a@b.test', display_name: 'A', role };
  const db = { query: () => Promise.resolve([row]) } as unknown as PlatformDbService;
  const ctx = {
    getHandler: () => Reflect.get(Sample.prototype, method) as unknown,
    getClass: () => Sample,
    switchToHttp: () => ({ getRequest: () => ({ headers: { authorization: 'Bearer a.b.c' } }), getResponse: () => ({ header: () => undefined }) }),
  } as unknown as ExecutionContext;
  return new AdminAuthGuard(new Reflector(), verifier, db).canActivate(ctx);
}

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
