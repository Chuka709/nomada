import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import nextConfig from '../next.config';
import { waited } from '@/support/tickets-api';
import { ApiError, call } from '@/lib/api';
import { proxy as proxyPage } from '@/proxy';
import { proxy } from '@/server/api-proxy';
import { parseServerEnv } from '@/server/env';
import { sessionFromTokens } from '@/server/oidc';
import { safeReturnTo, sessionCookie, type Session } from '@/server/session';
import { addMonths, priceLine, startMonths, thisMonth } from '@/billing/price-text';
import { stateOf, today } from '@/billing/invoices-api';
import { lastDay, money, monthly } from '@/billing/module-text';
import {
  exportText,
  filterTenants,
  historyText,
  mailLines,
  monthText,
  nearLimit,
  purgedLines,
  stepText,
} from '@/tenants/tenant-text';
import type { Tenant } from '@/tenants/tenants-api';

const base = {
  OIDC_ISSUER: 'http://localhost:8180/realms/nomada-staff',
  SESSION_SECRET: 'test_secret_test_secret_test_secret_123',
};
const env = parseServerEnv(base);
const session: Session = {
  at: 'staff.access.token',
  rt: 'staff.refresh.token',
  atExp: Math.floor(Date.now() / 1000) + 300,
  sub: 's1',
  email: 'support@staff.local',
};

describe('тохиргоо, нэвтрэлт', () => {
  it('харилцагчийн realm, http гадаад issuer, богино нууцыг татгалзана', () => {
    expect(() => parseServerEnv({ ...base, OIDC_ISSUER: 'http://localhost:8180/realms/gps' })).toThrow(/realm/);
    expect(() => parseServerEnv({ ...base, OIDC_ISSUER: 'http://idp.example.com/realms/nomada-staff' })).toThrow(
      /https/,
    );
    expect(() => parseServerEnv({ ...base, SESSION_SECRET: 'short' })).toThrow(/SESSION_SECRET/);
    const example = { ...base, SESSION_SECRET: 'local_only_admin_local_only_admin_secret' };
    expect(() => parseServerEnv({ ...example, APP_URL: 'https://admin.example.com' })).toThrow(/SESSION_SECRET/);
    expect(parseServerEnv(example).APP_URL).toBe('http://localhost:3002');
  });

  it('cookie-ийн нэр харилцагчийн вэбийнхээс өөр; буцах хаяг зөвхөн энэ сайт', async () => {
    const c = await sessionCookie(env, session);
    expect(c).toMatchObject({ name: 'nomada_admin_session', options: { httpOnly: true, path: '/' } });
    expect(c.value).not.toContain('staff.access.token');
    expect(safeReturnTo('/tenants/1')).toBe('/tenants/1');
    expect(safeReturnTo('//evil.example')).toBe('/');
  });

  it('ажилтны token-д tenant_id байхгүй нь зөв', () => {
    const tokens = {
      access_token: 'a',
      refresh_token: 'r',
      claims: () => ({ sub: 's1', email: 'x@staff.local' }),
      expiresIn: () => 300,
    } as unknown as Parameters<typeof sessionFromTokens>[1];
    expect(sessionFromTokens(env, tokens)).toMatchObject({ sub: 's1', email: 'x@staff.local' });
  });
});

it('хуудас маягтын Origin-ийг арилгахгүй («Гарах» ажиллана), өөр сайтад суулгагдахгүй', async () => {
  const [all] = (await nextConfig.headers?.()) ?? [];
  const h = new Map(all?.headers.map((x) => [x.key, x.value]));
  expect(h.get('referrer-policy')).toBe('same-origin');
  for (const [k, v] of Object.entries(base)) vi.stubEnv(k, v);
  const res = proxyPage(new NextRequest('http://localhost:3002/tenants'));
  expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  expect(res.headers.get('content-security-policy')).toContain("connect-src 'self';");
  vi.unstubAllEnvs();
});

describe('proxy', () => {
  const send = async (over: { method?: 'GET' | 'POST'; origin?: string; cookie?: string | undefined }) => {
    const upstream = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ items: [] })));
    const r = await proxy(
      env,
      {
        method: over.method ?? 'GET',
        segments: ['tenants'],
        search: '',
        headers: new Headers(over.origin ? { origin: over.origin } : {}),
        sessionCookie: 'cookie' in over ? over.cookie : (await sessionCookie(env, session)).value,
        body: () => Promise.resolve('{}'),
      },
      upstream,
    );
    return { status: r.response.status, upstream };
  };

  it('админ API руу Bearer-тэй дамжуулна', async () => {
    const { status, upstream } = await send({});
    expect(status).toBe(200);
    const [url, init] = upstream.mock.calls[0] ?? [];
    expect(url).toBe('http://localhost:3200/admin/v1/tenants');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer staff.access.token');
  });

  it('нэвтрээгүй 401; өөр сайтаас (харилцагчийн вэб ч) бичих 403', async () => {
    expect((await send({ cookie: undefined })).status).toBe(401);
    const cross = await send({ method: 'POST', origin: 'http://localhost:3000' });
    expect(cross.status).toBe(403);
    expect(cross.upstream).not.toHaveBeenCalled();
  });
});

describe('API дуудлага', () => {
  const reply = (status: number, body: unknown) => () => Promise.resolve(Response.json(body, { status }));
  it('API-ийн тайлбарыг харуулна; хэлбэр буруу бол алдаа', async () => {
    const conflict = call(z.null(), 'x', {}, reply(409, { detail: 'байгууллага аль хэдийн эзэнтэй' }));
    await expect(conflict).rejects.toMatchObject({ status: 409, message: 'байгууллага аль хэдийн эзэнтэй' });
    await expect(call(z.null(), 'x', {}, reply(403, {}))).rejects.toThrow(/эрх танд алга/);
    await expect(call(z.object({ id: z.string() }), 'x', {}, reply(200, {}))).rejects.toBeInstanceOf(ApiError);
  });
});

it('бичих хүсэлтийн хариу ирээгүй бол эхлээд шалгахыг хэлнэ', async () => {
  const gone = () => Promise.resolve(Response.json({ error: { message: 'API хариу өгсөнгүй' } }, { status: 504 }));
  await expect(call(z.null(), 'x', { method: 'POST', body: {} }, gone)).rejects.toThrow(/Хийгдсэн эсэхийг/);
  await expect(call(z.null(), 'x', {}, gone)).rejects.toThrow(/Дахин оролдоно уу/);
});

describe('бичвэр', () => {
  const t = (over: Partial<Tenant>): Tenant => ({
    id: '1',
    name: 'Алтан Зам ХХК',
    status: 'active',
    unit_limit: 100,
    timezone: 'Asia/Ulaanbaatar',
    units: 10,
    active_devices: 0,
    created_at: '2026-12-01T00:00:00Z',
    ...over,
  });

  it('шүүлт: том жижиг үсэг хамаарахгүй, төлөвтэй хамт', () => {
    const all = [t({}), t({ id: '2', name: 'Өлзий', status: 'suspended' })];
    expect(filterTenants(all, ' алтан', '').map((x) => x.id)).toEqual(['1']);
    expect(filterTenants(all, '', 'suspended').map((x) => x.id)).toEqual(['2']);
    expect(filterTenants(all, 'өЛЗ', 'active')).toEqual([]);
  });

  it('лимит дөхсөн, сарын нэр', () => {
    expect([89, 90, 100].map((units) => nearLimit({ units, unit_limit: 100 }))).toEqual([false, true, true]);
    expect(monthText('2026-02')).toBe('2026 оны 2-р сар');
  });

  it('түүх: зөвхөн өөрчлөгдсөн талбар, төлөв монголоор', () => {
    const before = { name: 'А', unit_limit: 5, status: 'active' };
    const after = { name: 'А', unit_limit: 8, status: 'soft_blocked' };
    expect(historyText({ action: 'tenant.update', object_id: null, before, after }).lines).toEqual([
      'Машины лимит: 5 → 8',
      'Төлөв: Идэвхтэй → Төлбөрийн хаалт',
    ]);
    expect(
      historyText({
        action: 'tenant.rule_limit',
        object_id: null,
        before: { rule_cost_limit: null },
        after: { rule_cost_limit: 500 },
      }).lines,
    ).toEqual(['машины тооноос → 500']);
    expect(historyText({ action: 'шинэ.үйлдэл', object_id: null, before: null, after: null }).title).toBe(
      'шинэ.үйлдэл',
    );
  });
});

describe('гэрээ дууссаны устгал', () => {
  it('акт: тэгийг орхино, бусад хүснэгт нийлнэ', () => {
    const counts = { rows: { units: 5, zones_x: 2, zones_y: 3 }, files: 0, accounts: 1, positions: 9, raw_packets: 0, device_connections: 0 };
    expect(purgedLines(counts)).toEqual([
      ['Машин', 5],
      ['Байршлын бичлэг', 9],
      ['Нэвтрэх бүртгэл', 1],
      ['Бусад бичлэг', 5],
    ]);
  });
  it('и-мэйл хүрээгүй бол ажилтанд хэлнэ', () => {
    const n = { sent: 0, failed: 0, pending: 0 };
    expect(mailLines({ state: 'waiting', mails: { closed: { ...n, failed: 1, sent: 1 } } })).toEqual([
      ['Мэдэгдэл', 'хүрсэнгүй, утсаар холбогдоно уу'],
    ]);
    expect(mailLines({ state: 'done', mails: {} })[0]?.[1]).toContain('илгээгээгүй');
    expect(stepText('шинэ')).toBe('шинэ');
  });
});

describe('нэхэмжлэл', () => {
  it('төлөв: хэсэгчлэн төлсөн ч хэтэрсэн бол хэтэрсэн; 0 төгрөгийнх төлсөн', () => {
    const i = { status: 'issued', kind: 'monthly', overdue: false, outstanding: 1 } as const;
    expect(stateOf(i)).toBe('open');
    expect(stateOf({ ...i, overdue: true })).toBe('overdue');
    expect(stateOf({ ...i, outstanding: 0 })).toBe('paid');
    expect(stateOf({ ...i, kind: 'correction', outstanding: null })).toBe('correction');
    expect(stateOf({ ...i, status: 'draft', outstanding: null })).toBe('draft');
  });
  it('төлбөрийн өдөр Улаанбаатарын цагаар', () => {
    expect(today(new Date('2026-12-31T17:00:00Z'))).toBe('2027-01-01');
  });
  it('түүх: дүн, дугаартай', () => {
    const after = { number: 'N2027-00001', amount: 50_000, paid_on: '2027-01-02' };
    expect(historyText({ action: 'payment.add', object_id: 'x', before: null, after })).toEqual({
      title: 'Төлбөр бүртгэсэн: N2027-00001',
      lines: ['50,000 ₮, 2027-01-02'],
    });
  });
});

describe('үнэ', () => {
  it('сар Улаанбаатарын цагаар; эхлэх сар зөвхөн анхны үнэд энэ сараас', () => {
    expect(thisMonth(new Date('2026-12-31T17:00:00Z'))).toBe('2027-01');
    expect(addMonths('2026-12', 1)).toBe('2027-01');
    expect(addMonths('2026-11', 1)).toBe('2026-12');
    expect(startMonths('2026-12', false)[0]).toBe('2027-01');
    expect(startMonths('2026-12', true)[0]).toBe('2026-12');
  });
  it('одоогийн, өмнөх, товлосон үнийг ялгана', () => {
    const row = (from: string, amount: number, item: 'unit' | 'alerts' = 'unit') => ({
      item,
      from,
      basis: 'unit' as const,
      amount,
    });
    const all = [
      row('2027-03', 4),
      row('2026-10', 1),
      row('2027-01', 3),
      row('2026-12', 2),
      row('2026-12', 9, 'alerts'),
    ];
    const l = priceLine(all, 'unit', '2026-12');
    expect([l.current?.amount, l.previous?.amount, l.planned.map((p) => p.amount)]).toEqual([2, 1, [3, 4]]);
    expect(priceLine(all, 'reports', '2026-12')).toEqual({ current: null, previous: null, planned: [] });
  });
  it('мөнгө, сарын дүн, сүүлийн өдөр', () => {
    expect([money(0), money(999), money(1234567)]).toEqual(['0 ₮', '999 ₮', '1,234,567 ₮']);
    expect(monthly({ basis: 'unit', amount: 2000 }, 5)).toBe(10_000);
    expect(monthly({ basis: 'tenant', amount: 2000 }, 5)).toBe(2000);
    expect(lastDay('2027-01-01')).toBe('12-р сарын 31');
  });
  it('түүх: үнэ, модуль', () => {
    const h = {
      action: 'tenant_price.set',
      object_id: 'alerts',
      before: { basis: 'unit', amount: 2000 },
      after: { basis: null, amount: null, from: '2027-02-01' },
    };
    expect(historyText(h)).toEqual({
      title: 'Гэрээний үнэ: Анхааруулга',
      lines: ['2,000 ₮, машин тутам → жагсаалтын үнэ, 2027 оны 2-р сараас'],
    });
  });
});

it('өгөгдөл татах багц: төлөв, холбоосын байдал', () => {
  const e = {
    id: 'e',
    by_staff: true,
    status: 'ready' as const,
    units_done: 3,
    units_total: 3,
    bytes: 1.5 * 1024 ** 3,
    created_at: '',
    expires_at: null,
    links: [
      { email: 'a@x.mn', state: 'sent' as const },
      { email: 'b@x.mn', state: 'failed' as const },
    ],
  };
  expect(exportText(e)).toEqual({ status: 'Бэлэн, 1.5 ГБ', links: 'a@x.mn: илгээсэн, b@x.mn: и-мэйл хүрсэнгүй' });
  expect(exportText({ ...e, status: 'running', bytes: null, links: [] }).status).toBe('Бэлдэж байна: 3 / 3 машин');
  expect(historyText({ action: 'support_view.create', object_id: 'u', before: null, after: { name: 'Бат' } })).toEqual({
    title: 'Хэрэглэгчээр харах холбоос үүсгэсэн',
    lines: ['Бат'],
  });
  expect(historyText({ action: 'data_export.send', object_id: null, before: null, after: null }).title).toContain(
    'холбоос',
  );
});

describe('дэмжлэгийн хүсэлт', () => {
  it('хүлээсэн хугацаа', () => {
    const now = new Date('2026-12-30T10:00:00Z');
    expect(waited('2026-12-30T09:55:30Z', now)).toBe('4 мин');
    expect(waited('2026-12-30T07:00:00Z', now)).toBe('3 цаг');
    expect(waited('2026-12-28T06:00:00Z', now)).toBe('2 хоног 4 цаг');
    expect(waited('2026-12-30T10:00:05Z', now)).toBe('0 мин');
  });
});
