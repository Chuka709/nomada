import { readFileSync } from 'node:fs';
import { HttpException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { MIN_APP_VERSION, requireAppVersion } from '../../src/auth/app-version';

describe('аппын хамгийн бага хувилбар (ADR-0037)', () => {
  it('хуучныг 426 app_outdated-аар буцаана', () => {
    try {
      requireAppVersion('2', 3);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(HttpException);
      expect((err as HttpException).getStatus()).toBe(426);
      expect((err as HttpException).getResponse()).toMatchObject({ code: 'app_outdated' });
    }
  });
  it('тэнцүү, шинэ, толгойгүй, танигдахгүй утгыг нэвтрүүлнэ', () => {
    for (const v of ['3', '10', undefined, '', 'x', '1.2', ['1', '2']]) expect(() => { requireAppVersion(v, 3); }).not.toThrow();
  });
  it('түгээж байгаа апп өөрөө хуучирсан болохгүй', () => {
    const src = readFileSync('../mobile/src/version.ts', 'utf8');
    expect(Number(/APP_VERSION = (\d+);/.exec(src)?.[1])).toBeGreaterThanOrEqual(MIN_APP_VERSION);
  });
});
