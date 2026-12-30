import { type CallHandler, type ExecutionContext, Logger } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { lastValueFrom, of, throwError } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AllowApiKey, cleanIp, reads } from '../../src/auth/api-key';
import { KeyReadInterceptor, KeyReads, MAX_IPS } from '../../src/auth/key-reads';
import type { DatabaseService } from '../../src/db/database.service';

afterEach(() => vi.restoreAllMocks());
const noop = (): void => { /* зөвхөн тэмдэглэгээ */ };

class Sample {
  @AllowApiKey('states:read', reads('states', (s: { unit_id?: string }) => s.unit_id)) states(): void { noop(); }
  @AllowApiKey('orders:write') write(): void { noop(); }
}
type Written = { key: string; from: number | null; to: number | null; n: number; records: number; units: string[]; ips: string[] };
const setup = () => {
  const query = vi.fn<(sql: string, args: unknown[]) => Promise<unknown[]>>(() => Promise.resolve([]));
  const db = { withTenant: (_t: string, fn: (tx: { query: typeof query }) => Promise<unknown>) => fn({ query }) };
  const log = new KeyReads(db as unknown as DatabaseService);
  const written = (): Written[] => query.mock.calls.flatMap(([, a]) => JSON.parse(a[1] as string) as Written[]);
  const add = (o: object = {}) => {
    log.add('t', { key: 'k', kind: 'states', from: null, to: null, at: 1_000, records: 1, units: ['a'], ip: '10.0.0.1', ...o });
  };
  const i = new KeyReadInterceptor(new Reflector(), log);
  const call = (handler: 'states' | 'write', body: CallHandler['handle'], opts: { key?: boolean; query?: object } = {}) => {
    const req = {
      ip: '::ffff:10.0.0.9', query: opts.query,
      principal: { tenantId: 't', userId: 'k', ...(opts.key === false ? {} : { apiKey: { id: 'k', name: 'x', scopes: [] } }) },
    };
    const ctx = { getType: () => 'http', getHandler: () => Object.getOwnPropertyDescriptor(Sample.prototype, handler)?.value as unknown, switchToHttp: () => ({ getRequest: () => req }) };
    return lastValueFrom(i.intercept(ctx as unknown as ExecutionContext, { handle: body }));
  };
  return { query, log, written, add, call };
};

describe('KeyReads', () => {
  it('ижил асуултыг нэгтгэнэ: `to` = одоо гэж байнга асуухад ч нэг бичлэг; өөр хугацаа тусдаа', async () => {
    const s = setup();
    await s.log.flush();
    expect(s.query).not.toHaveBeenCalled();
    s.add({ from: 0, to: 900_001 });
    s.add({ from: 10, to: 900_500, units: ['b', 'a'], records: 2, ip: '10.0.0.2' });
    s.add({ from: 0, to: 1_800_001 });
    await s.log.flush();
    expect(s.written()).toMatchObject([
      { from: 0, to: 1_800_000, n: 2, records: 3, units: ['a', 'b'], ips: ['10.0.0.1', '10.0.0.2'] },
      { from: 0, to: 2_700_000, n: 1 },
    ]);
  });

  it('сан унасан бол алдагдахгүй; IP-ийн тоо хязгаартай', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(noop);
    const s = setup();
    s.add();
    s.query.mockRejectedValueOnce(new Error('сан унасан'));
    await s.log.flush();
    for (let n = 0; n < 30; n++) s.add({ ip: `10.1.0.${String(n)}`, units: [`u${String(n)}`] });
    await s.log.flush();
    const last = s.written().at(-1);
    expect([last?.n, last?.units.length, last?.ips.length]).toEqual([31, 31, MAX_IPS]);
  });
});

describe('KeyReadInterceptor', () => {
  it('жагсаалт, нэг объектын амжилттай хариуг бичнэ', async () => {
    const s = setup();
    const body = { data: [{ unit_id: 'a' }, { unit_id: 'b' }, {}] };
    expect(await s.call('states', () => of(body), { query: { from: '1970-01-02T00:00:00Z', to: 'буруу' } })).toBe(body);
    await s.call('states', () => of({ unit_id: 'c' }));
    await s.log.flush();
    expect(s.written()).toMatchObject([
      { key: 'k', from: 86_400_000, to: null, records: 3, units: ['a', 'b'], ips: ['10.0.0.9'] },
      { from: null, records: 1, units: ['c'] },
    ]);
  });

  it('хүн, бичдэг эрх, алдаатай хариуг бичихгүй', async () => {
    const s = setup();
    await s.call('states', () => of({ unit_id: 'a' }), { key: false });
    await s.call('write', () => of({ id: 'a' }));
    await expect(s.call('states', () => throwError(() => new Error('404')))).rejects.toThrow('404');
    await s.log.flush();
    expect(s.query).not.toHaveBeenCalled();
  });
});

it('cleanIp: inet-д орох хэлбэр', () => {
  expect(['::ffff:10.0.0.1', 'fe80::1%eth0', '2001:db8::1'].map(cleanIp)).toEqual(['10.0.0.1', 'fe80::1', '2001:db8::1']);
});
