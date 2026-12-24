import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { parsePush } from '@/alerts/push';

interface Win {
  url: string;
  visibilityState: string;
  focus: () => Promise<void>;
  postMessage: (m: unknown) => void;
}
const code = readFileSync(new URL('../public/alert-sw.js', import.meta.url), 'utf8');
const CHROME = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const SAFARI = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';

function worker(windows: Win[], userAgent = CHROME) {
  const on: Record<string, (e: unknown) => void> = {};
  const showNotification = vi.fn<(title: string, o: object) => Promise<void>>(() => Promise.resolve());
  const openWindow = vi.fn<(p: string) => Promise<null>>(() => Promise.resolve(null));
  const self = {
    navigator: { userAgent },
    addEventListener: (name: string, f: (e: unknown) => void) => {
      on[name] = f;
    },
    clients: { matchAll: () => Promise.resolve(windows), openWindow },
    registration: { showNotification },
  };
  runInNewContext(code, { self, URL });
  const fire = async (name: string, e: object) => {
    let wait: Promise<unknown> = Promise.resolve();
    on[name]?.({
      ...e,
      waitUntil: (p: Promise<unknown>) => {
        wait = p;
      },
    });
    await wait;
  };
  return {
    showNotification,
    openWindow,
    push: (data: unknown) =>
      fire('push', { data: { json: () => (data === undefined ? JSON.parse('{') : data) as unknown } }),
    click: (path: unknown) => fire('notificationclick', { notification: { close: () => undefined, data: { path } } }),
  };
}
const win = (path: string, visibilityState = 'hidden') => ({
  url: `https://nomada.test${path}`,
  visibilityState,
  focus: vi.fn(() => Promise.resolve()),
  postMessage: vi.fn(),
});
const NOTE = {
  title: 'Хурд — 6929',
  body: 'Ноцтой',
  tag: 'a1',
  path: '/alerts?id=a1',
  severity: 'critical',
  test: false,
};

describe('анхааруулгын service worker', () => {
  it('хаалттай, далд, зөвхөн жолоочийн апп нээлттэй үед харуулна', async () => {
    for (const windows of [[], [win('/map')], [win('/m/home', 'visible')]]) {
      const w = worker(windows);
      await w.push(NOTE);
      expect(w.showNotification).toHaveBeenCalledWith(
        'Хурд — 6929',
        expect.objectContaining({ tag: 'a1', requireInteraction: true, data: { path: '/alerts?id=a1' } }),
      );
    }
  });
  it('хуудас харагдаж байвал апп доторх цонх хангалттай; туршилт, Safari-д үргэлж', async () => {
    const chrome = worker([win('/map', 'visible')]);
    await chrome.push(NOTE);
    expect(chrome.showNotification).not.toHaveBeenCalled();
    await chrome.push({ ...NOTE, test: true });
    expect(chrome.showNotification).toHaveBeenCalledOnce();
    const safari = worker([win('/map', 'visible')], SAFARI);
    await safari.push(NOTE);
    expect(safari.showNotification).toHaveBeenCalledOnce();
  });
  it('уншигдаагүй push-д ч ерөнхий мэдэгдэл', async () => {
    for (const data of [undefined, null, { title: 5 }]) {
      const w = worker([]);
      await w.push(data);
      expect(w.showNotification).toHaveBeenCalledWith('Шинэ анхааруулга', expect.anything());
    }
  });
  it('дарахад нээлттэй хуудас руу, үгүй бол шинэ цонх; өөр сайт руу хэзээ ч', async () => {
    const open = win('/map');
    const w = worker([win('/m/home', 'visible'), win('/'), open]);
    await w.click('/alerts?id=a1');
    expect(open.focus).toHaveBeenCalled();
    expect(open.postMessage).toHaveBeenCalledWith({ open: '/alerts?id=a1' });
    const closed = worker([win('/')]);
    for (const bad of ['//evil.test', 'https://evil.test', '/\\evil.test', undefined]) await closed.click(bad);
    await closed.click('/alerts?id=a1');
    expect(closed.openWindow.mock.calls.map((c) => c[0])).toEqual([
      '/alerts',
      '/alerts',
      '/alerts',
      '/alerts',
      '/alerts?id=a1',
    ]);
  });
});

it('хадгалсан бүртгэл: эвдэрсэн бол унтраалттай', () => {
  const s = { id: 'd', user: 'a@b.mn', at: 1 };
  expect(parsePush(JSON.stringify(s))).toEqual(s);
  for (const raw of [null, '', '{', '{"id":1}']) expect(parsePush(raw)).toBeNull();
});
