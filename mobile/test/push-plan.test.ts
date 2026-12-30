import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { choiceFor, NO_CHOICE, planPush } from '@/push-plan';

const joined = { ...NO_CHOICE, driver: 'a' };

describe('мэдэгдлийн төлөв', () => {
  it('зөвшөөрөл асуугаагүй бол өөрөө бүртгүүлэхгүй', () => {
    expect(planPush('unsupported', joined, 'a')).toEqual({ status: 'hidden', join: null });
    expect(planPush('ask', NO_CHOICE, 'a')).toEqual({ status: 'off', join: null });
    expect(planPush('denied', joined, 'a')).toEqual({ status: 'denied', join: null });
  });
  it('зөвшөөрсөн бол нээх бүрд дахин бүртгүүлнэ; өөрөө унтраасан бол үгүй', () => {
    expect(planPush('granted', joined, 'a')).toEqual({ status: 'on', join: { fresh: false } });
    expect(planPush('granted', NO_CHOICE, 'a')).toEqual({ status: 'off', join: { fresh: false } });
    expect(planPush('granted', { ...joined, off: true }, 'a')).toEqual({ status: 'off', join: null });
  });
  it('өөр жолооч нэвтэрсэн бол шинэ хаяг авна', () => {
    expect(planPush('granted', joined, 'b')).toEqual({ status: 'off', join: { fresh: true } });
    const off = { driver: 'a', off: true, later: true };
    expect(choiceFor(off, 'a')).toEqual(off);
    expect(planPush('granted', choiceFor(off, 'b'), 'b')).toEqual({ status: 'off', join: { fresh: true } });
  });
});

describe('service worker', () => {
  const sw = readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  type Handler = (e: unknown) => void;
  const run = (lang?: string) => {
    const on: Record<string, Handler> = {};
    const shown: { title: string; options: { body: string; tag: string } }[] = [];
    const windows: { url: string; focus: () => Promise<unknown>; postMessage: (m: unknown) => void }[] = [];
    const opened: string[] = [];
    const self = {
      __FILES__: [],
      location: { origin: 'https://x.test' },
      addEventListener: (type: string, h: Handler) => void (on[type] = h),
      registration: {
        showNotification: (title: string, options: { body: string; tag: string }) => {
          shown.push({ title, options });
          return Promise.resolve();
        },
      },
      clients: {
        matchAll: () => Promise.resolve(windows),
        openWindow: (u: string) => Promise.resolve(opened.push(u)),
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-implied-eval -- сервер worker модуль биш, өөрийн файл
    (new Function('self', 'caches', sw) as (s: unknown, c: unknown) => void)(self, {
      match: () => (lang === undefined ? Promise.reject(new Error('кэш алга')) : Promise.resolve(new Response(lang))),
    });
    const fire = async (type: string, e: object) => {
      const waits: Promise<unknown>[] = [];
      on[type]?.({ ...e, waitUntil: (p: Promise<unknown>) => void waits.push(p) });
      await Promise.all(waits);
    };
    return { fire, shown, windows, opened };
  };
  const data = (v: unknown) => ({ data: { json: () => v } });

  it('төрлөөр ерөнхий бичвэр; танихгүй, хоосон ирсэн ч заавал харуулна', async () => {
    const w = run();
    await w.fire('push', data({ kind: 'message' }));
    await w.fire('push', data({ kind: 'шинэ' }));
    await w.fire('push', { data: null });
    expect(w.shown.map((s) => s.title)).toEqual(['Шинэ мессеж', 'Nomada', 'Nomada']);
    expect(w.shown[0]?.options.tag).toBe('message');
  });
  it('мэдэгдэл аппын сонгосон хэлээр; танихгүй хэл монгол', async () => {
    for (const [lang, title] of [
      ['en', 'New message'],
      ['ru', 'Новое сообщение'],
      ['de', 'Шинэ мессеж'],
    ]) {
      const w = run(lang);
      await w.fire('push', data({ kind: 'message' }));
      expect(w.shown[0]?.title).toBe(title);
    }
  });
  it('дарахад нээлттэй аппыг, байхгүй бол шинээр нээнэ', async () => {
    const w = run();
    const notification = { tag: 'message', close: () => undefined };
    w.windows.push({
      url: 'https://x.test/map',
      focus: () => Promise.reject(new Error('диспетчерийн цонх')),
      postMessage: () => undefined,
    });
    await w.fire('notificationclick', { notification });
    expect(w.opened).toEqual(['/m/chat']);
    const told: unknown[] = [];
    w.windows.push({
      url: 'https://x.test/m/home',
      focus: () => Promise.resolve(),
      postMessage: (m) => void told.push(m),
    });
    await w.fire('notificationclick', { notification });
    expect(told).toEqual([{ open: 'message' }]);
    expect(w.opened).toHaveLength(1);
  });
});
