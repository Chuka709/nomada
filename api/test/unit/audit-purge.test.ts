import { expect, it, vi } from 'vitest';
import { AuditPurge } from '../../src/notify/audit-purge';

const setup = (left: number) => {
  let rest = left;
  const purgeAuditLog = vi.fn((limit: number) => {
    const n = Math.min(limit, rest);
    rest -= n;
    return Promise.resolve(n);
  });
  const log = vi.fn();
  return { purgeAuditLog, log, p: new AuditPurge({ purgeAuditLog }, { log, batch: 10, everyMs: 1, retryMs: 1 }) };
};

it('багцаар, дуустал устгана', async () => {
  const s = setup(25);
  await s.p.purge();
  expect(s.purgeAuditLog).toHaveBeenCalledTimes(3);
  expect(s.p.deleted).toBe(25);
  expect(s.p.lastSuccessAt).not.toBeNull();
});

it('зогсоход багцын дараа дуусна, амжилттай гэж тэмдэглэхгүй', async () => {
  const s = setup(1_000);
  await s.p.purge(AbortSignal.abort());
  expect([s.p.deleted, s.p.lastSuccessAt]).toEqual([10, null]);
});

it('сан унахад нэг л удаа мэдэгдэж, сэргэхэд үргэлжилнэ', async () => {
  const s = setup(3);
  s.purgeAuditLog.mockRejectedValueOnce(new Error('x')).mockRejectedValueOnce(new Error('x'));
  const stop = new AbortController();
  const running = s.p.run(stop.signal);
  await vi.waitFor(() => {
    expect(s.p.deleted).toBe(3);
  });
  stop.abort();
  await running;
  expect(s.log.mock.calls.map((c) => String(c[0]))).toEqual(['warn', 'info']);
});
