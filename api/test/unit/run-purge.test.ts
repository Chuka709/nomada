import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { composeClosing } from '../../src/notify/messages';
import { filePrefixes, type PurgeIo, runPurge } from '../../src/purge/run-purge';

const job = { id: 'c', tenant_id: 'T', attempt: 1 };
function io(x: { left?: number; deleting?: boolean } = {}) {
  const order: string[] = [];
  let [left, rows, pending] = [x.left ?? 5, 2, 1];
  const counts: Record<string, number> = {};
  const remove = vi.fn(() => Promise.resolve());
  const fake: PurgeIo = {
    db: {
      accounts: () => Promise.resolve([{ kind: 'staff', subject: 'a' }, { kind: 'driver', subject: 'gone' }]),
      deleteRows: () => (order.push('rows'), Promise.resolve(rows-- > 0)),
      deleteOutbox: () => (order.push('outbox'), Promise.resolve({ deleted: 0, pending: pending-- > 0 ? 1 : 0 })),
      count: (_, key, n) => ((counts[key] = (counts[key] ?? 0) + n), Promise.resolve()),
      finish: () => (order.push('finish'), Promise.resolve()),
    },
    removeAccount: (a) => (order.push('account'), Promise.resolve(a.subject !== 'gone')),
    storage: { removePrefix: () => (order.push('files'), Promise.resolve(2)), put: (k) => (order.push(k), Promise.resolve()) },
    history: {
      rows: (t) => Promise.resolve(t === 'positions' ? left : 0),
      deleting: () => {
        left = 0;
        return Promise.resolve(x.deleting ?? false);
      },
      delete: remove,
    },
    removeState: () => (order.push('valkey'), Promise.resolve()),
  };
  return { fake, order, counts, remove };
}
const run = (fake: PurgeIo, signal = new AbortController().signal, waitMs = 1_000) => runPurge(job, fake, { batch: 1, waitMs, pollMs: 1, signal });

describe('байгууллага устгах дараалал', () => {
  it('бүртгэл → мөр → файл → түүх → төлөв → Kafka → тэмдэг → дуусгах', async () => {
    const { fake, order, counts, remove } = io();
    await run(fake);
    expect([...new Set(order)]).toEqual(['account', 'rows', 'files', 'valkey', 'outbox', 'purged/T.json', 'finish']);
    expect(counts).toEqual({ accounts: 1, files: 12, positions: 5 });
    expect(remove).toHaveBeenCalledTimes(1);
  });
  it('өмнөх оролдлогын mutation ажиллаж байвал дахин эхлүүлэхгүй, хоёр тоолохгүй', async () => {
    const { fake, counts, remove } = io({ deleting: true });
    await run(fake);
    expect(remove).not.toHaveBeenCalled();
    expect(counts['positions']).toBeUndefined();
  });
  it('хугацаанд амжаагүй бол алхмын нэртэй алдаа, тэмдэг бичихгүй', async () => {
    const { fake, order } = io();
    fake.db.deleteOutbox = () => Promise.resolve({ deleted: 0, pending: 1 });
    await expect(run(fake, undefined, 200)).rejects.toMatchObject({ step: 'outbox' });
    expect(order).not.toContain('finish');
    expect(order).not.toContain('purged/T.json');
  });
  it('түрээс алдвал тэр даруй зогсоно', async () => {
    const { fake, order } = io();
    const ctl = new AbortController();
    fake.removeAccount = () => {
      ctl.abort(new Error('түрээс'));
      return Promise.resolve(true);
    };
    await expect(run(fake, ctl.signal)).rejects.toThrow('түрээс');
    expect(order).not.toContain('rows');
  });
  it('файлын түлхүүр бүр устгах угтварт орно: шинэ төрөл нэмбэл энд унана', () => {
    const src = join(__dirname, '../../src');
    const keys = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts'))
      .flatMap((f) => [...readFileSync(join(src, f), 'utf8').matchAll(/`(\w+)\/\$\{(?:\w+\.)?tenant(?:Id|_id)?\}/g)].map((m) => String(m[1])));
    expect(new Set(keys)).toEqual(new Set(filePrefixes('x').map((p) => p.split('/')[0])));
  });
});

it('и-мэйл: өдөр байгууллагын цагаар, холбоос, архивын 12 сар', () => {
  const m = {
    id: '1', message_id: 'closing-1', language: 'mn' as const, attempt: 1, email: 'a@b.mn', organization: 'Алтай', timezone: 'Asia/Ulaanbaatar',
    purge_after: new Date('2027-01-28T20:00:00Z'), finished_at: new Date('2027-01-29T20:00:00Z'),
  };
  const closed = composeClosing({ ...m, kind: 'closed' }, 'https://w');
  expect(closed.subject).toContain('2027-01-29');
  expect(closed.link).toEqual({ label: 'Өгөгдлөө татах', url: 'https://w/settings/export' });
  expect(composeClosing({ ...m, kind: 'reminder' }, 'https://w').lines[0]).toContain('2027-01-29');
  const deleted = composeClosing({ ...m, kind: 'deleted' }, 'https://w').lines.join(' ');
  expect(deleted).toContain('2027-01-30');
  expect(deleted).toContain('12 сарын дотор');
  expect(deleted).toContain('10 жил');
});
