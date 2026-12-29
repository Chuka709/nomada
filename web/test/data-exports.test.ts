import { describe, expect, it, vi } from 'vitest';
import { actionText, OBJECT_LABEL } from '@/audit/audit-text';
import { checkLink, listExports, sizeText, tokenOf, whenIso } from '@/data-exports/data-exports-api';
import { proxy } from '@/server/api-proxy';
import { parseServerEnv } from '@/server/env';
import { exportFile } from '@/server/export-file';

const env = parseServerEnv({
  OIDC_ISSUER: 'http://localhost:8180/realms/gps',
  SESSION_SECRET: 'test_secret_test_secret_test_secret_123',
  API_URL: 'http://api.test:3100',
  APP_URL: 'http://web.test',
});
const TOKEN = `exp_${'a'.repeat(64)}`;
const form = (origin: string, body = `token=${TOKEN}`): Request =>
  new Request('http://web.test/export/file', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });

describe('өгөгдөл татах холбоос', () => {
  it('token зөвхөн зөв хэлбэрээр', () => {
    expect(tokenOf(`#${TOKEN}`)).toBe(TOKEN);
    for (const h of ['', '#expired', `#drv_${'a'.repeat(64)}`, `#${TOKEN}x`]) expect(tokenOf(h)).toBeNull();
  });

  it('410 бол хүчингүй, бусад алдаа бол дахин оролдох', async () => {
    const reply = (status: number) => vi.fn<typeof fetch>(() => Promise.resolve(Response.json({}, { status })));
    expect(await checkLink(TOKEN, reply(410))).toBeNull();
    await expect(checkLink(TOKEN, reply(502))).rejects.toThrow('502');
  });

  it('маягтын token API-д биеэр очно, файл дамжина', async () => {
    const api = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response('zip', {
          headers: { 'content-type': 'application/zip', 'content-disposition': 'attachment' },
        }),
      ),
    );
    const res = await exportFile(env, form('http://web.test'), api);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('zip');
    const [url, init] = api.mock.calls[0] ?? [];
    expect(url).toBe('http://api.test:3100/v1/data-export-links/file');
    expect(init?.body).toBe(JSON.stringify({ token: TOKEN }));
    expect(new Headers(init?.headers).get('authorization')).toBeNull();
  });

  it('хүчингүй болсон, өөр сайтаас ирсэн бол хуудас руу буцна', async () => {
    const api = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({}, { status: 410 })));
    const gone = await exportFile(env, form('http://web.test'), api);
    expect([gone.status, gone.headers.get('location')]).toEqual([303, '/export#expired']);
    expect((await exportFile(env, form('http://evil.test'), api)).status).toBe(303);
    expect(api).toHaveBeenCalledTimes(1);
  });

  it('том файл: хугацаа толгой ирэх хүртэл л тоологдоно', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let signal: AbortSignal | null | undefined;
      const slow = vi.fn<typeof fetch>((_, init) => {
        signal = init?.signal;
        return Promise.resolve(new Response('zip'));
      });
      const r = {
        method: 'POST' as const,
        segments: ['data-export-links', 'file'],
        search: '',
        headers: new Headers({ origin: 'http://web.test' }),
        sessionCookie: undefined,
        anonymous: true,
        body: () => Promise.resolve('{}'),
      };
      await proxy(env, r, slow);
      vi.advanceTimersByTime(600_000);
      expect(signal?.aborted).toBe(false);
      const stuck = vi.fn<typeof fetch>(
        (_, init) =>
          new Promise((_ok, fail) => {
            init?.signal?.addEventListener('abort', () => {
              fail(init.signal?.reason as Error);
            });
          }),
      );
      const waiting = proxy(env, r, stuck);
      await vi.waitFor(() => {
        expect(stuck).toHaveBeenCalled();
      });
      vi.advanceTimersByTime(120_000);
      expect((await waiting).response.status).toBe(504);
    } finally {
      vi.useRealTimers();
    }
  });
});

it('жагсаалт, хэмжээ, цаг, бүртгэлийн нэр', async () => {
  const row = {
    id: 'e',
    status: 'ready',
    by_support: false,
    units_done: 2,
    units_total: 2,
    bytes: 5e9,
    created_at: '2026-12-29T01:00:00Z',
    finished_at: null,
    expires_at: null,
  };
  expect(
    await listExports(() => Promise.resolve(Response.json({ data: [row], delete_after: '2027-01-28T00:00:00Z' }))),
  ).toEqual({
    data: [row],
    delete_after: '2027-01-28T00:00:00Z',
  });
  expect([sizeText(10), sizeText(5 * 1024 ** 2), sizeText(1.5 * 1024 ** 3)]).toEqual([
    '1 МБ-аас бага',
    '5 МБ',
    '1.5 ГБ',
  ]);
  expect(whenIso('2026-12-29T01:00:00Z', 'Asia/Hovd')).toBe('2026-12-29 08:00');
  expect(OBJECT_LABEL['data_export']).toBe('Өгөгдлийн багц');
  const e = {
    id: '1',
    at: '',
    actor: { type: 'user', id: null, name: null },
    object: { type: 'data_export', id: 'e', name: null },
    changes: [],
  };
  expect(actionText({ ...e, action: 'create' } as unknown as Parameters<typeof actionText>[0])).toBe('бэлдүүлсэн');
  expect(actionText({ ...e, action: 'export' } as unknown as Parameters<typeof actionText>[0])).toBe('татсан');
});
