import { describe, expect, it, vi } from 'vitest';
import {
  ago,
  type Device,
  EMPTY_DEVICE,
  fromDevice,
  getState,
  installDevice,
  linkOf,
  modelName,
  suspiciousImei,
  toInstall,
  toUpdate,
} from '@/units/device-api';
import type { UnitState } from '@/units/unit-state';

const U = '019b76f9-2c8a-7e49-b8ff-0b45b9b2a706';
const models = [
  { id: 'teltonika-fmb920', vendor: 'Teltonika', name: 'FMB920', protocol: 'teltonika', port: 5027 },
  { id: 'teltonika-fmb120', vendor: 'Teltonika', name: 'FMB120', protocol: 'teltonika', port: 5027 },
];
const device: Device = {
  id: 'd1',
  device_identifier: '356307042441013',
  protocol: 'teltonika',
  model: 'FMB920',
  model_id: 'teltonika-fmb920',
  sim_phone: '99112233',
  sim_iccid: null,
  sim_operator: 'Мобиком',
  installed_at: '2026-12-20T00:00:00Z',
  removed_at: null,
};
const reply = (status: number, body: unknown) =>
  vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

describe('төхөөрөмж суурилуулах, солих', () => {
  it('зай, зураасыг цэвэрлэнэ; хоосон талбарыг илгээхгүй', () => {
    const v = { ...EMPTY_DEVICE, imei: ' 861234 500000011 ', model: 'teltonika-fmb920', phone: '9911-2233' };
    expect(toInstall(v, device)).toEqual({
      ok: true,
      body: { device_identifier: '861234500000011', model_id: 'teltonika-fmb920', sim_phone: '99112233' },
    });
  });
  it('дутуу, буруу утга; одоогийн төхөөрөмжөөр нь солихгүй', () => {
    const r = toInstall({ ...EMPTY_DEVICE, phone: 'abc', iccid: '12' }, null);
    expect(r.ok ? [] : Object.keys(r.errors).sort()).toEqual(['iccid', 'imei', 'model', 'phone']);
    const same = toInstall({ ...fromDevice(device) }, device);
    expect(same.ok ? null : same.errors.imei).toMatch(/одоо суурилуулсан/);
  });
  it('replace-ийг илгээнэ', async () => {
    const f = reply(201, device);
    await installDevice(U, { device_identifier: 'x123', model_id: 'm' }, true, f);
    expect(f.mock.calls[0]?.[0]).toBe(`/api/v1/units/${U}/devices`);
    expect(JSON.parse(f.mock.calls[0]?.[1]?.body as string)).toMatchObject({ replace: true });
  });
  it('IMEI-ийн шалгах орон', () => {
    expect(suspiciousImei('490154203237518')).toBe(false);
    expect(suspiciousImei('490154203237581')).toBe(true);
    // 15 оронтой тоо биш танигчийг (H02, Wialon) шүүмжлэхгүй.
    expect(suspiciousImei('6029')).toBe(false);
  });
});

describe('мэдээлэл засах', () => {
  it('зөвхөн өөрчилсөн талбар; арилгасан нь null; загварын нэр хамт солигдоно', () => {
    expect(toUpdate(fromDevice(device), device, models)).toEqual({ ok: true, body: {} });
    const v = { ...fromDevice(device), phone: '', model: 'teltonika-fmb120' };
    expect(toUpdate(v, device, models)).toEqual({
      ok: true,
      body: { sim_phone: null, model_id: 'teltonika-fmb120', model: 'FMB120' },
    });
  });
});

describe('холболт', () => {
  const state = (last: string | null, status: 'online' | 'offline'): UnitState => ({
    unit_id: U,
    device_time: null,
    position: null,
    moving: false,
    connection: { status, last_message_at: last },
  });
  it('солихоос өмнөх мессежийг шинэ төхөөрөмжийнх гэж үзэхгүй', () => {
    expect(linkOf(state(null, 'offline'), device).kind).toBe('waiting');
    expect(linkOf(state('2026-12-19T23:59:00Z', 'online'), device).kind).toBe('waiting');
    // Солих агшинд замд явсан хуучин төхөөрөмжийн мессеж.
    expect(linkOf(state('2026-12-20T00:00:03Z', 'online'), device).kind).toBe('waiting');
    expect(linkOf(state('2026-12-20T00:01:00Z', 'online'), device).kind).toBe('online');
    expect(linkOf(state('2026-12-20T00:01:00Z', 'offline'), device).kind).toBe('offline');
  });
  it('байршил харах эрхгүй бол null, бусад алдаа гарна', async () => {
    expect(await getState(U, reply(403, {}))).toBeNull();
    await expect(getState(U, reply(503, {}))).rejects.toThrow();
  });
  it('хугацаа, загварын нэр', () => {
    const m = 60_000;
    expect([0, 5 * m, 120 * m, 3 * 1440 * m].map((d) => ago(0, d))).toEqual([
      'дөнгөж сая',
      '5 минутын өмнө',
      '2 цагийн өмнө',
      '3 өдрийн өмнө',
    ]);
    expect(modelName(device, models)).toBe('Teltonika FMB920');
    expect(modelName({ ...device, model: null, model_id: null, protocol: 'wialon' }, models)).toBe(
      'Тодорхойгүй (wialon)',
    );
  });
});
