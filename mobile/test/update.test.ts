// Заавал шинэчлэх (ADR-0037): хуучирсан гэсэн хариу илгээгдээгүй үйлдлийг татгалзсан болгохгүй, устгахгүй.
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listJobs } from '@/install/api';
import { isOutdated, onOutdated, setOutdated } from '@/outdated';
import { APP_VERSION } from '@/version';

afterEach(() => {
  setOutdated(false);
  vi.restoreAllMocks();
});

describe('хуучирсан хувилбар', () => {
  it('хувилбараа илгээнэ; 426 дэлгэцийг хааж, сүлжээ тасрах, дахин зөвшөөрөхөд нээнэ', async () => {
    const f = vi.spyOn(globalThis, 'fetch');
    const told = vi.fn();
    const off = onOutdated(told);
    const old = () => Response.json({ code: 'app_outdated' }, { status: 426 });
    f.mockResolvedValueOnce(old());
    await expect(listJobs()).rejects.toMatchObject({ kind: 'outdated' });
    expect(new Headers(f.mock.calls[0]?.[1]?.headers).get('x-app-version')).toBe(String(APP_VERSION));
    expect(isOutdated()).toBe(true);
    f.mockRejectedValueOnce(new TypeError('offline'));
    await expect(listJobs()).rejects.toMatchObject({ kind: 'offline' });
    expect(isOutdated()).toBe(false);
    f.mockResolvedValueOnce(old());
    await expect(listJobs()).rejects.toThrow();
    // Бусад алдаа хувилбарын тухай юу ч хэлэхгүй.
    f.mockResolvedValueOnce(Response.json({}, { status: 503 }));
    await expect(listJobs()).rejects.toThrow();
    expect(isOutdated()).toBe(true);
    f.mockResolvedValueOnce(Response.json({ data: [] }));
    await listJobs();
    expect(isOutdated()).toBe(false);
    expect(told).toHaveBeenCalledTimes(4);
    off();
  });
});

describe('service worker-ийн шинэчлэл', () => {
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  const start = (windows: string[]) => {
    const on: Record<string, (e: unknown) => void> = {};
    const skipWaiting = vi.fn();
    const self = {
      __FILES__: ['/m/_expo/new.js'],
      location: { origin: 'https://x.test' },
      addEventListener: (type: string, h: (e: unknown) => void) => void (on[type] = h),
      clients: { matchAll: () => Promise.resolve(windows.map((p) => ({ url: `https://x.test${p}` }))) },
      skipWaiting,
    };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- сервер worker модуль биш, өөрийн файл
    (new Function('self', 'caches', sw) as (s: unknown, c: unknown) => void)(self, {});
    const send = async (data: unknown): Promise<unknown> => {
      let done: unknown;
      let reply: unknown;
      on['message']?.({
        data,
        ports: [{ postMessage: (m: unknown) => (reply = m) }],
        waitUntil: (p: unknown) => (done = p),
      });
      await done;
      return reply;
    };
    return { send, skipWaiting };
  };

  it('хуудас шинэ хувилбараараа нээгдсэн эсэхийг хэлнэ', async () => {
    const w = start([]);
    expect(await w.send({ type: 'covers', scripts: ['/m/_expo/new.js'] })).toBe(true);
    expect(await w.send({ type: 'covers', scripts: ['/m/_expo/old.js'] })).toBe(false);
  });
  it('асуугаагүй солих нь өөр цонхыг эвдэхгүй; товч дарвал солино', async () => {
    const two = start(['/m/home', '/m/install/jobs']);
    await two.send({ type: 'activate', alone: true });
    expect(two.skipWaiting).not.toHaveBeenCalled();
    await two.send({ type: 'activate', alone: false });
    expect(two.skipWaiting).toHaveBeenCalledOnce();
    const one = start(['/m/home', '/map']);
    await one.send({ type: 'activate', alone: true });
    expect(one.skipWaiting).toHaveBeenCalledOnce();
  });
});
