import { EventEmitter } from 'node:events';
import type { ServerResponse } from 'node:http';
import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { KeyUsage } from '../../src/auth/key-usage';
import type { DatabaseService } from '../../src/db/database.service';

afterEach(() => vi.restoreAllMocks());

const setup = () => {
  const query = vi.fn<(sql: string, args: unknown[]) => Promise<unknown[]>>(() => Promise.resolve([]));
  const db = { withTenant: (_t: string, fn: (tx: { query: typeof query }) => Promise<unknown>) => fn({ query }) };
  const usage = new KeyUsage(db as unknown as DatabaseService);
  const written = () => query.mock.calls.filter(([s]) => s.startsWith('INSERT')).map(([, a]) => JSON.parse(a[1] as string) as { key: string; status: number; n: number }[]);
  const request = (status: number, ...events: string[]) => {
    const res = Object.assign(new EventEmitter(), { statusCode: status });
    usage.track(res as unknown as ServerResponse, 't', 'k');
    for (const e of events) res.emit(e);
  };
  return { query, usage, written, request };
};

describe('KeyUsage', () => {
  it('ижил хариуг нэг мөрд нэгтгэнэ; салсан холболт 499; хүсэлтгүй бол санд хандахгүй', async () => {
    const { query, usage, written, request } = setup();
    await usage.flush();
    expect(query).not.toHaveBeenCalled();
    request(200, 'finish', 'close');
    request(200, 'finish', 'close');
    request(200, 'close');
    await usage.flush();
    expect(written()[0]?.map((r) => [r.status, r.n])).toEqual([[200, 2], [499, 1]]);
    await usage.flush();
    expect(written()).toHaveLength(1);
  });

  it('сан унасан бол тоо алдагдахгүй, дараагийн удаа нэмэгдэнэ', async () => {
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const { query, usage, written, request } = setup();
    request(200, 'finish');
    query.mockRejectedValueOnce(new Error('сан унасан'));
    await usage.flush();
    request(200, 'finish');
    await usage.flush();
    expect(written().at(-1)?.map((r) => r.n)).toEqual([2]);
  });
});
