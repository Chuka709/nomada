import { describe, expect, it, vi } from 'vitest';
import { boundsOf, type Cell, detailOf, levelOf, LEVELS, loadCoverage, share } from '../src/network/coverage-api';
import { type MessageNetwork, networkText, operatorName } from '../src/network/network-text';

const cell = (over: Partial<Cell>): Cell => ({
  id: 'a',
  units: 1,
  points: 10,
  no_network: 0,
  late: 0,
  signal_percent: null,
  ring: [
    [106, 47],
    [107, 48],
  ],
  ...over,
});

describe('хамрах хүрээ', () => {
  it('нүдний ангилал: сүлжээгүй нь дохионоос, дохио нь хоцролтоос давуу', () => {
    expect(levelOf(cell({ no_network: 1, signal_percent: 90 }))).toBe('none');
    expect([0, 25, 26, 50, 51, 75, 76, 100].map((s) => levelOf(cell({ signal_percent: s, late: 10 })))).toEqual([
      's1',
      's1',
      's2',
      's2',
      's3',
      's3',
      's4',
      's4',
    ]);
    expect(levelOf(cell({ late: 5 }))).toBe('late');
    expect(levelOf(cell({ late: 4 }))).toBe('unknown');
    expect(new Set(LEVELS.map((l) => l.color)).size).toBe(LEVELS.length);
  });

  it('томруулахад нүд жижгэрнэ', () => {
    expect([4.6, 6.9, 7, 9.9, 10, 16].map(detailOf)).toEqual([5, 5, 7, 7, 8, 8]);
  });

  it('хувь: тэг биш жижиг утга 0 болж харагдахгүй', () => {
    expect([share(0, 10), share(1, 0), share(1, 10_000), share(1, 1000), share(1, 3)]).toEqual([
      '0%',
      '0%',
      '<0.1%',
      '0.1%',
      '33.3%',
    ]);
  });

  it('хүрээ нь бүх нүдийг багтаана; нүдгүй бол null', () => {
    expect(boundsOf([])).toBeNull();
    expect(boundsOf([cell({}), cell({ ring: [[100, 50]] })])).toEqual([
      [100, 47],
      [107, 50],
    ]);
  });

  it('хүсэлт: сонгосон хоног, машин, түвшин', async () => {
    const body = {
      detail: 7,
      truncated: false,
      summary: { points: 0, units: 0, reported: 0, no_network: 0, late: 0, signal_percent: null },
      operators: [],
      cells: [],
    };
    const fetchFn = vi.fn((url: string) => Promise.resolve(Response.json(body, { headers: { 'x-url': url } })));
    const now = Date.parse('2026-12-30T00:00:00Z');
    await loadCoverage({ days: 7, unitId: 'u1', detail: 7, now }, fetchFn as unknown as typeof fetch);
    await loadCoverage({ days: 1, unitId: '', detail: 5, now }, fetchFn as unknown as typeof fetch);
    const [one, all] = fetchFn.mock.calls.map(([u]) => new URL(u, 'http://x').searchParams);
    expect(Object.fromEntries(one ?? [])).toEqual({
      from: '2026-12-23T00:00:00.000Z',
      to: '2026-12-30T00:00:00.000Z',
      detail: '7',
      unit_id: 'u1',
    });
    expect(all?.has('unit_id')).toBe(false);
  });
});

describe('сүлжээ үгээр', () => {
  const net = (over: Partial<MessageNetwork>): MessageNetwork => ({
    registered: null,
    operator: null,
    generation: null,
    signal_percent: null,
    ...over,
  });
  it('мэдэгдэх хэсгийг л бичнэ', () => {
    expect(networkText(net({}))).toBeNull();
    expect(networkText(net({ registered: false, signal_percent: 0 }))).toBe('Сүлжээгүй');
    expect(
      networkText(
        net({
          registered: true,
          operator: { code: '42888', name: 'Unitel' },
          generation: '2g',
          signal_percent: 80,
        }),
      ),
    ).toBe('Unitel · 2G · 80%');
    expect(networkText(net({ signal_percent: 0 }))).toBe('0%');
  });
  it('танигдаагүй оператор кодоороо', () => {
    expect(operatorName({ code: '46001', name: null })).toBe('460 01');
  });
});
