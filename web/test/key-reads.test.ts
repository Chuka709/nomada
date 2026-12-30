import { describe, expect, it, vi } from 'vitest';
import { byDay, KIND_LABEL, type KeyRead, listReads, listReadUnits, period } from '@/api-keys/reads-api';

const READ: KeyRead = {
  id: 'r/1',
  api_key: { id: 'k', name: 'TMS', revoked: true },
  day: '2026-12-31',
  kind: 'tracks',
  data_from: '2026-12-01',
  data_to: '2026-12-31',
  first_at: '2026-12-30T17:00:00Z',
  last_at: '2026-12-31T02:00:00Z',
  requests: 3,
  records: 900,
  unit_count: 2,
  ips: ['10.0.0.1'],
};
const reply = (body: unknown) =>
  vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body), { status: 200 })));

describe('API түлхүүрийн уншилтын бүртгэл', () => {
  it('зөвхөн сонгосон шүүлтийг илгээнэ', async () => {
    const f = reply({ data: [READ], next_cursor: 'n' });
    expect(await listReads({ key: '', kind: '', unit: '' }, null, f)).toEqual({ data: [READ], next_cursor: 'n' });
    await listReads({ key: 'k', kind: 'tracks', unit: 'u' }, 'n', f);
    expect(f.mock.calls.map(([u]) => u)).toEqual([
      '/api/v1/api-key-reads?limit=50',
      '/api/v1/api-key-reads?limit=50&api_key_id=k&kind=tracks&unit_id=u&after=n',
    ]);
    const g = reply({ data: [{ id: 'u', name: 'A', plate_number: null }], next_cursor: null });
    expect((await listReadUnits('r/1', null, g)).data).toHaveLength(1);
    expect(g.mock.calls[0]?.[0]).toBe('/api/v1/api-key-reads/r%2F1/units?limit=200');
  });

  it('хугацаа: нэг өдөр, хүрээ, нэг тал нь нээлттэй, хугацаагүй', () => {
    const p = (data_from: string | null, data_to: string | null) => period({ data_from, data_to });
    expect(p('2026-12-01', '2026-12-31')).toBe('2026-12-01 – 2026-12-31');
    expect(p('2026-12-01', '2026-12-01')).toBe('2026-12-01');
    expect(p('2026-12-01', null)).toBe('2026-12-01-өөс хойш');
    expect(p(null, '2026-12-01')).toBe('2026-12-01 хүртэл');
    expect(p(null, null)).toBe('');
  });

  it('өдрөөр бүлэглэнэ; гэрээний бүх төрөл нэртэй', async () => {
    const days = byDay([READ, { ...READ, id: '2' }, { ...READ, id: '3', day: '2026-12-30' }]);
    expect(days.map((d) => [d.day, d.reads.length])).toEqual([
      ['2026-12-31', 2],
      ['2026-12-30', 1],
    ]);
    const { readFileSync } = await import('node:fs');
    const yaml = readFileSync('../schemas/openapi/v1/openapi.yaml', 'utf8');
    const kinds = /^ {4}ApiKeyRead:[\s\S]*?enum: \[(.+)\]/m.exec(yaml)?.[1]?.split(', ');
    expect(Object.keys(KIND_LABEL)).toEqual(kinds);
  });
});
