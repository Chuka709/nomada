// Өдрийн гүйлт, мото цаг (ADR-0053): тайлангийнхтай ижил нийлбэр, өдрийн хил, мэдрэгчгүй машин, алдаатай машин.
import { describe, expect, it } from 'vitest';
import { composeMaintenance } from '../../src/notify/messages';
import { MaintenanceMail } from '../../src/notify/types';
import { daily, type Points, segment } from '../../src/reports/segments';
import { computeUsage, startUnitUsage, type UnitDay, type UsageJob, usagePerDay } from '../../src/reports/unit-usage';

const HOUR = 3_600_000;
const D0 = Date.UTC(2026, 11, 10);
const RULE = { minMinutes: 5, speedKmh: 3 };
/** Минут тутам 60 км/ц-ээр хойш явна. */
function drive(from: number, to: number, ign: number): Points {
  const n = Math.round((to - from) / 60_000) + 1;
  const at = (f: (i: number) => number): number[] => Array.from({ length: n }, (_, i) => f(i));
  return {
    length: n, t: Float64Array.from(at((i) => from + i * 60_000)), lat: Float64Array.from(at((i) => 47 + i / 111.195)), lon: new Float64Array(n).fill(106),
    speed: new Float32Array(n).fill(60), ign: new Int8Array(n).fill(ign),
  };
}
const job = (o: Partial<UsageJob> = {}): UsageJob => ({
  tenant_id: 't', unit_id: 'u', timezone: 'UTC', ignition: true, stop_min: 5, stop_speed: 3, from_day: '2026-12-10', to_day: '2026-12-11', ...o,
});

describe('usagePerDay', () => {
  it('шөнө дамнасан явалтыг хоёр өдөрт хуваана, нийлбэр нь тайлантай ижил', () => {
    const p = drive(D0 + 23 * HOUR, D0 + 26 * HOUR, 1);
    const days = [D0, D0 + 24 * HOUR, D0 + 48 * HOUR];
    const [a, b] = usagePerDay(p, RULE, true, days);
    expect(a?.km).toBeCloseTo(60, 0);
    expect(b?.km).toBeCloseTo(120, 0);
    expect((a?.engineMs ?? 0) / HOUR).toBeCloseTo(1, 1);
    expect((b?.engineMs ?? 0) / HOUR).toBeCloseTo(2, 1);
    const report = daily(p, segment(p, RULE), days).reduce((n, d) => n + d.km, 0);
    expect((a?.km ?? 0) + (b?.km ?? 0)).toBeCloseTo(report, 6);
  });
  it('мэдрэгч эхний өдөр ажиллаагүй бол тэр өдрийн «0 цаг» биш, мэдэгдэхгүй', () => {
    const p = drive(D0 + 20 * HOUR, D0 + 28 * HOUR, 1);
    for (let i = 0; i < p.length; i++) if ((p.t[i] ?? 0) < D0 + 24 * HOUR) p.ign[i] = 0;
    const [a, b] = usagePerDay(p, RULE, true, [D0, D0 + 24 * HOUR, D0 + 48 * HOUR]);
    expect(a).toEqual({ km: expect.closeTo(240, -1) as number, engineMs: null });
    expect((b?.engineMs ?? 0) / HOUR).toBeCloseTo(4, 1);
  });
  it('асаалтын мэдрэгчгүй бол мото цаг мэдэгдэхгүй; өгөгдөлгүй өдөр 0', () => {
    const days = [D0, D0 + 24 * HOUR];
    expect(usagePerDay(drive(D0, D0 + HOUR, -1), RULE, true, days)[0]?.engineMs).toBeNull();
    expect(usagePerDay(drive(D0, D0 + HOUR, 1), RULE, false, days)[0]?.engineMs).toBeNull();
    expect(usagePerDay(drive(D0, D0 - 60_000, 1), RULE, true, days)).toEqual([{ km: 0, engineMs: 0 }]);
  });
});

it('computeUsage: захын өдрийг уншина, гэвч зөвхөн хүссэн өдрүүдийг буцаана', async () => {
  const asked: number[] = [];
  const days = await computeUsage(job(), (_t, _u, from, to) => {
    asked.push(from, to);
    return Promise.resolve(drive(D0 - HOUR, D0 + 25 * HOUR, 1));
  }, new AbortController().signal);
  expect(asked).toEqual([D0 - 24 * HOUR, Math.min(D0 + 72 * HOUR, asked[1] ?? 0)]);
  expect(days.map((d) => d.day)).toEqual(['2026-12-10', '2026-12-11']);
  expect(days[0]?.km).toBeCloseTo(1440, -1);
  expect(days[1]?.km).toBeCloseTo(60, 0);
});

it('уншигдахгүй машин бусдыг зогсоохгүй, түр алгасагдана', async () => {
  const saved: UnitDay[][] = [];
  const skips: string[][] = [];
  const logs: string[] = [];
  let left = ['bad', 'good'];
  const db = {
    unitUsageDue: (skip: readonly string[]) => {
      skips.push([...skip]);
      const next = left.find((x) => !skip.includes(x));
      return Promise.resolve(next ? job({ unit_id: next }) : null);
    },
    saveUnitUsage: (j: UsageJob, d: readonly UnitDay[]) => {
      left = left.filter((x) => x !== j.unit_id);
      saved.push([...d]);
      return Promise.resolve();
    },
  };
  const points = (_t: string, u: string) => (u === 'bad' ? Promise.reject(new Error('уншсангүй')) : Promise.resolve(drive(D0, D0 + HOUR, 1)));
  const loop = startUnitUsage(db, points, { log: (_l, text) => logs.push(text), describe: String });
  await expect.poll(() => saved.length, { timeout: 5000 }).toBe(1);
  await loop.stop();
  expect(skips[1]).toEqual(['bad']);
  expect(logs).toHaveLength(1);
});

describe('composeMaintenance', () => {
  const item = (o: object = {}) => ({ unit_name: 'Ачааны 1', plate_number: '1234 УБА', name: 'Тос', state: 'overdue', due_on: null, ...o });
  const mail = (items: object[], total = items.length): MaintenanceMail =>
    MaintenanceMail.parse({ tenant_id: 't', user_id: 'u', day: '2026-12-23', attempt: 1, email: 'a@b.test', name: 'Бат', today: '2026-12-24', total, items });
  it('нэг бол гарчигт машин, засвар; олон бол тоо', () => {
    const one = composeMaintenance(mail([item()]), 'https://w');
    expect(one.subject).toBe('Ачааны 1 (1234 УБА) · Тос · хийх хугацаа өнгөрсөн');
    expect(one.link.url).toBe('https://w/units/maintenance');
    const many = composeMaintenance(mail([item(), item({ state: 'soon', due_on: '2027-01-05', plate_number: 'Ачааны 1' })], 25), 'https://w');
    expect(many.subject).toBe('25 засвар үйлчилгээг төлөвлөнө үү');
    expect(many.lines.slice(1, 3)).toEqual(['Ачааны 1 · Тос · хийх хугацаа дөхсөн · 2027-01-05', 'ба өөр 23']);
  });
});
