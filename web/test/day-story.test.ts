import { describe, expect, it, vi } from 'vitest';
import { dayLines, daySentences, loadDay, type Trip } from '../src/units/day-story';
import { clock } from '../src/ui/when';

const T0 = Date.parse('2026-12-30T00:10:00Z');
const MIN = 60_000;
const HOME = { lat: 47.9, lon: 106.9 };
const YARD = { lat: 47.95, lon: 107 };
const at = (min: number): string => clock(new Date(T0 + min * MIN));
const seg = (kind: Trip['kind'], from: number, to: number, more: Partial<Trip> = {}): Trip => ({
  id: `${kind}${String(from)}`,
  kind,
  start_at: new Date(T0 + from * MIN).toISOString(),
  end_at: new Date(T0 + to * MIN).toISOString(),
  open_start: false,
  start_position: HOME,
  end_position: HOME,
  duration_s: (to - from) * 60,
  distance_km: kind === 'trip' ? 12.4 : null,
  silent_km: null,
  max_speed_kmh: kind === 'trip' ? 72.4 : null,
  short_stops: kind === 'trip' ? 0 : null,
  ...more,
});
const night = seg('stop', 0, 480, { open_start: true });
const out = seg('trip', 480, 515, { end_position: YARD });
const yard = seg('stop', 515, 540, { start_position: YARD });
const back = seg('trip', 540, 575, { start_position: YARD, short_stops: 2, silent_km: 1.5 });
const rest = seg('stop', 575, 700, { end_at: null, end_position: null });

describe('машины өдөр үгээр', () => {
  it('гарсан, зогссон, буцсан: шөнийн ба сүүлийн зогсолт замын зогсолтод орохгүй', () => {
    expect(daySentences([night, out, yard, back, rest], true)).toEqual([
      `Анх ${at(480)} цагт хөдөлсөн.`,
      '1 удаа зогссон, 24.8 км явсан, замд 1 ц 10 мин.',
      `${at(575)} цагт гарсан газраа буцаж ирсэн.`,
    ]);
  });
  it('өөр газар дууссан, зогсолтгүй', () => {
    expect(daySentences([night, out], false)).toEqual([
      `Анх ${at(480)} цагт хөдөлсөн.`,
      '12.4 км явсан, замд 35 мин.',
      `Сүүлд ${at(515)} цагт зогссон.`,
    ]);
  });
  it('өдрийн зааг дээр явж байсан', () => {
    const all = seg('trip', 0, 60, { open_start: true, end_at: null, end_position: null });
    expect(daySentences([all], false)).toEqual([
      'Өдөр эхлэхэд замд явж байсан.',
      '12.4 км явсан, замд 1 ц 00 мин.',
      'Өдөр дуусахад замд явж байсан.',
    ]);
    expect(daySentences([all], true)[2]).toBe(`Замд явж байна, сүүлийн мэдээлэл ${at(60)}.`);
  });
  it('яваагүй, мэдээлэлгүй өдрийг ялгана', () => {
    expect(daySentences([night], false)).toEqual(['Энэ өдөр яваагүй.']);
    expect(daySentences([], false)).toEqual(['Энэ өдөр мэдээлэл ирээгүй.']);
    expect(daySentences([], true)).toEqual(['Өнөөдөр мэдээлэл ирээгүй байна.']);
  });
  it('мөр: зогсолт газартай, аялал км, хурдтай', () => {
    const lines = dayLines([night, out, yard, back, rest], true);
    expect(lines.map((l) => l.text)).toEqual([
      `${at(480)} цаг хүртэл зогссон`,
      '35 мин · дээд хурд 72 км/ц',
      '25 мин зогссон',
      '35 мин · дээд хурд 72 км/ц · 2 богино зогсолт · 1.5 км нь мэдээлэлгүй',
      `2 ц 05 мин зогсож байна, сүүлийн мэдээлэл ${at(700)}`,
    ]);
    expect(lines[2]).toMatchObject({ time: at(515), at: YARD, title: null });
    expect(lines[1]).toMatchObject({ at: null, title: '12.4 км явсан' });
    const whole = { ...night, end_at: null };
    expect(dayLines([whole], false)[0]?.text).toBe('Өдөржин зогссон');
    expect(dayLines([rest], false)[0]?.text).toBe('Өдөр дуустал зогссон');
  });
});

describe('loadDay', () => {
  it('өнөөдрийг одоог хүртэл, ирээдүйн өдөрт хүсэлт явуулахгүй', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ data: [night], next_cursor: null })));
    const now = Date.parse('2026-12-30T12:00:00Z');
    expect(await loadDay('u1', '2026-12-30', now, f)).toHaveLength(1);
    const url = new URL(f.mock.calls[0]?.[0] as string, 'http://x');
    expect(url.pathname).toBe('/api/v1/units/u1/trips');
    expect(url.searchParams.get('to')).toBe('2026-12-30T12:00:00.000Z');
    expect(await loadDay('u1', '2027-01-05', now, f)).toEqual([]);
    expect(f).toHaveBeenCalledTimes(1);
  });
});
