// Хэмжих нэгж (ADR-0035): хөрвүүлэлт, оруулсан хязгаар буцаж ижил гарах, мэдрэгчийн нэгж таних.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sensorLimit, sensorValue } from '@/alerts/alert-list';
import { conditionText } from '@/alerts/rule-form';
import { formatArea, formatLength } from '@/geofences/geometry';
import { distanceText as proofDistance } from '@/orders/ProofSection';
import { limitError } from '@/reports/report-format';
import { km } from '@/routes/route-draft';
import { saveUnits } from '@/preferences/preferences-api';
import {
  fromKmh,
  localUnit,
  METRIC,
  parseUnits,
  rememberUnits,
  speedText,
  syncUnits,
  toKmh,
  units,
  unitsCookie,
} from '@/ui/units';

const US = { distance: 'mi', volume: 'gal' } as const;
beforeEach(() => {
  vi.stubGlobal('document', { cookie: '' });
  vi.stubGlobal('window', { location: { protocol: 'https:' } });
});
afterEach(() => {
  rememberUnits(METRIC);
  vi.unstubAllGlobals();
});

describe('хэмжих нэгж', () => {
  it('cookie: буцаад ижил; гэмтсэн бол метрээр', () => {
    expect(parseUnits(unitsCookie(US))).toEqual(US);
    for (const bad of [undefined, '', 'x|y', '|']) expect(parseUnits(bad)).toEqual(METRIC);
    rememberUnits(US);
    expect(document.cookie).toMatch(/^nomada_units=mi%7Cgal; path=\/; max-age=\d+; samesite=lax; secure$/);
    expect(units()).toEqual(US);
  });
  it('өөр төхөөрөмжөөс сольсон бол нэг л удаа дахин ачаална; cookie хаалттай бол ачаалахгүй', () => {
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { protocol: 'http:', reload } });
    syncUnits(METRIC);
    expect(reload).not.toHaveBeenCalled();
    syncUnits(US);
    syncUnits(US);
    expect(reload).toHaveBeenCalledTimes(1);
    vi.stubGlobal(
      'document',
      Object.freeze({
        get cookie() {
          return '';
        },
        set cookie(_: string) {
          /* хаалттай */
        },
      }),
    );
    syncUnits(METRIC);
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it('оруулсан миль/ц хадгалаад дахин нээхэд яг тэр тоо', () => {
    rememberUnits(US);
    for (let mph = 1; mph <= 186; mph++) expect(fromKmh(toKmh(mph))).toBe(mph);
    expect([toKmh(50), toKmh(186), toKmh(NaN)]).toEqual([80, 299, NaN]);
    rememberUnits(METRIC);
    expect([toKmh(80), fromKmh(80)]).toEqual([80, 80]);
  });
  it('хурд, зай, талбай', () => {
    rememberUnits(US);
    expect(speedText(96.04)).toBe('60 миль/ц');
    expect([km(850), km(12_400)]).toEqual(['0.5 миль', '7.7 миль']);
    expect([40, 1240, 32_000].map(proofDistance)).toEqual(['131 фут', '0.8 миль', '20 миль']);
    expect([formatLength(100), formatLength(9410)]).toEqual(['328 фут', '5.85 миль']);
    expect([formatArea(100), formatArea(20_000), formatArea(5_179_976)].map((s) => s.replace(/\s/g, ' '))).toEqual([
      '1 076 фут²',
      '4.9 акр',
      '2.00 миль²',
    ]);
  });
  it('тайлангийн хязгаарын заавар сонгосон нэгжээр', () => {
    rememberUnits(US);
    expect(['3', '50', '124'].map(limitError)).toEqual([null, null, null]);
    expect(limitError('125')).toBe('Хурдны хязгаар 3–124 миль/ц байна');
  });
  it('литр, км/ц мэдрэгч хөрвөнө, бусад нь хэвээр', () => {
    rememberUnits(US);
    const fuel = { name: 'Түлш', kind: 'fuel_level' as const, unit: 'л', op: 'below' as const, limit: 40, value: 37.9 };
    expect([sensorValue(fuel), sensorLimit(fuel, true)]).toEqual([
      '10.01 галлон',
      expect.stringContaining('10.57 галлон'),
    ]);
    expect(sensorValue({ ...fuel, unit: 'В' })).toBe('37.9 В');
    expect([localUnit(' Л. ').unit, localUnit('км/ч').unit, localUnit('%')]).toEqual([
      'галлон',
      'миль/ц',
      { unit: '%', factor: 1 },
    ]);
    rememberUnits(METRIC);
    expect(sensorValue(fuel)).toBe('37.9 л');
  });
  it('дүрмийн тайлбар', () => {
    rememberUnits(US);
    expect(conditionText({ type: 'speed', over_kmh: 80 }, [])).toBe('50 миль/ц-ээс хурдан');
  });
  it('хадгалах хүсэлт', async () => {
    const put = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        Response.json({
          timezone: 'UTC',
          own_timezone: null,
          organization_timezone: 'UTC',
          distance_unit: 'mi',
          volume_unit: 'gal',
        }),
      ),
    );
    expect(await saveUnits(US, put)).toMatchObject({ distance_unit: 'mi', language: 'mn' });
    expect(put.mock.calls[0]?.[1]).toMatchObject({ method: 'PUT', body: '{"distance_unit":"mi","volume_unit":"gal"}' });
  });
});
