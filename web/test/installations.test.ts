import { describe, expect, it, vi } from 'vitest';
import { dayFrom, installUrl, type Job, jobStatus, jobUnits, listJobs } from '@/installations/jobs-api';
import { type Checks, checkLines, eventText, unitState } from '@/installations/result-api';
import { driverEnv, installerEnv, parseServerEnv, type ServerEnv } from '@/server/env';
import { sessionFromTokens } from '@/server/oidc';
import { readSession, safeReturnTo, sessionCookie, type Session } from '@/server/session';
import config from '../next.config';

const staff = parseServerEnv({
  OIDC_ISSUER: 'http://localhost:8180/realms/gps',
  DRIVER_OIDC_ISSUER: 'http://localhost:8180/realms/nomada-drivers',
  INSTALLER_OIDC_ISSUER: 'http://localhost:8180/realms/nomada-installers',
  SESSION_SECRET: 'test_secret_test_secret_test_secret_123',
});
const installer = installerEnv(staff) as ServerEnv;
const driver = driverEnv(staff) as ServerEnv;
const session: Session = { at: 'a', rt: 'r', atExp: 9_999_999_999, sub: 'i1', email: '' };

describe('суурилуулагчийн тал тусдаа', () => {
  it('cookie нь өөр замтай, бусад талд хүчингүй', async () => {
    const c = await sessionCookie(installer, session);
    expect(c).toMatchObject({ name: 'nomada_installer_session', options: { path: '/m/install', httpOnly: true } });
    expect(await readSession(installer, c.value)).toMatchObject({ sub: 'i1' });
    expect(await readSession(driver, c.value)).toBeNull();
    expect(await readSession(staff, c.value)).toBeNull();
    expect(await readSession(installer, (await sessionCookie(driver, session)).value)).toBeNull();
    expect(installerEnv({ ...staff, INSTALLER_OIDC_ISSUER: undefined })).toBeNull();
  });
  it('нэвтэрсний дараа зөвхөн /m/install/ дотор', () => {
    expect(safeReturnTo('/m/install/jobs?x=1', installer.realm)).toBe('/m/install/jobs?x=1');
    for (const to of ['/m/home', '/map', '/m/install/../home', '//evil.com'])
      expect(safeReturnTo(to, installer.realm)).toBe('/m/install/jobs');
  });
  it('байгууллагагүй token зөвхөн энэ талд', () => {
    const tokens = {
      access_token: 'a',
      refresh_token: 'r',
      token_type: 'bearer',
      claims: () => ({ sub: 'i1' }),
      expiresIn: () => 300,
    } as unknown as Parameters<typeof sessionFromTokens>[1];
    expect(sessionFromTokens(installer, tokens).sub).toBe('i1');
    expect(() => sessionFromTokens(driver, tokens)).toThrow(/tenant_id/);
    expect(() => sessionFromTokens(staff, tokens)).toThrow(/tenant_id/);
  });
  it('API, нэвтрэлтийн замд апп HTML буцаахгүй', async () => {
    const r = await config.rewrites?.();
    const source = !r || Array.isArray(r) ? '' : (r.fallback?.[0]?.source ?? '');
    const re = new RegExp(`^/m/${source.slice('/m/:path('.length, -1)}$`);
    for (const p of ['/m/home', '/m/install/start', '/m/install/jobs', '/m/install/apiary']) expect(p).toMatch(re);
    for (const p of ['/m/api/x', '/m/auth/x', '/m/install/api/x', '/m/install/auth/login', '/m/_expo/x.js'])
      expect(p).not.toMatch(re);
  });
});

const job = (over: Partial<Job> = {}): Job => ({
  id: 'j1',
  status: 'invited',
  installer_name: 'Бат',
  installer_phone: '99887766',
  note: null,
  new_unit_limit: 0,
  units: [],
  expires_on: '2026-12-30',
  accepted_at: null,
  detached: false,
  invite_expires_at: '2026-12-24T00:00:00Z',
  closed_at: null,
  created_at: '2026-12-23T00:00:00Z',
  result_note: null,
  finished_units: 0,
  by_support: false,
  created_by: null,
  ...over,
});

describe('ажлын жагсаалт', () => {
  it('төлөв', () => {
    const s = (over: Partial<Job>) => jobStatus(job(over), () => 'ЦАГ');
    expect(s({})).toEqual({ title: 'Хүлээж аваагүй', detail: 'Холбоос ЦАГ хүртэл', bad: false });
    expect(s({ status: 'link_needed' }).detail).toMatch(/хугацаа дууссан/);
    expect(s({ status: 'link_needed', detached: true }).detail).toMatch(/PIN/);
    expect(s({ status: 'accepted' }).detail).toContain('2026-12-30');
    expect(s({ status: 'expired' }).bad).toBe(true);
    expect(s({ status: 'cancelled', closed_at: 'x' }).detail).toBe('ЦАГ');
  });
  it('машины нэрс', () => {
    const units = ['1', '2', '3', '4', '5'].map((n) => ({ id: n, name: n, plate_number: null }));
    expect(jobUnits({ units, new_unit_limit: 2 })).toEqual({ names: '1, 2, 3 ба өөр 2', extra: 'Шинэ машин 2 хүртэл' });
    expect(jobUnits({ units: [], new_unit_limit: 1 })).toEqual({ names: 'Шинэ машин 1 хүртэл', extra: null });
    expect(jobUnits({ units: [], new_unit_limit: 0 }).names).toBe('Машин үлдээгүй');
  });
  it('өдөр сар дамжина; token # ард; хуудаслалт', async () => {
    expect(dayFrom(new Date(2026, 11, 28), 7)).toBe('2027-01-04');
    const u = new URL(installUrl('https://app.example', 'ins_x'));
    expect([u.pathname, u.search, u.hash]).toEqual(['/m/install/start', '', '#ins_x']);
    const f = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ data: [job()], next_after: null })));
    await listJobs('closed', 'abc', f);
    expect(f.mock.calls[0]?.[0]).toContain('installation-jobs?status=closed&after=abc');
  });
});

describe('дүн', () => {
  const checks: Checks = {
    connection: { status: 'ok', messages: 3 },
    gps: { status: 'ok', satellites: 11 },
    ignition: { status: 'waiting', seen_on: true, seen_off: false },
    power: { status: 'not_sent', volts: null },
    complete: false,
  };
  it('дутуу шалгалт анхааруулна, илгээдэггүй тэжээл анхааруулахгүй', () => {
    expect(checkLines(checks).map((c) => [c.text, c.tone])).toEqual([
      ['Өгөгдөл ирсэн', 'ok'],
      ['Тогтсон, 11 дагуул', 'ok'],
      ['Зөвхөн асаасан нь ирсэн', 'open'],
      ['Илгээдэггүй', 'none'],
    ]);
    expect(checkLines({ ...checks, power: { status: 'ok', volts: 0 } })[3]).toMatchObject({
      text: '0.0 В',
      tone: 'ok',
    });
    expect(unitState({ finished_at: 'x', checks, device: null }).warn).toBe(true);
    expect(unitState({ finished_at: null, checks: null, device: null })).toEqual({ text: 'Хийгээгүй', warn: false });
  });
  it('үйлдлийн түүх; танихгүй төрөл эвдэхгүй', () => {
    expect(eventText({ kind: 'device_installed', detail: { identifier: '1', replaced: '2' } })).toBe(
      '1 холбосон, 2-ийг салгасан',
    );
    expect(eventText({ kind: 'unit_finished', detail: { complete: false } })).toContain('дутуу');
    expect(eventText({ kind: 'later', detail: {} })).toBe('Өөрчлөлт хийсэн');
  });
  it('уншигчийн WebAssembly зөвшөөрнө, eval үгүй', async () => {
    const csp = JSON.stringify(await config.headers?.());
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    expect(csp).not.toMatch(/[^-]unsafe-eval/);
  });
});
