import { describe, expect, it } from 'vitest';
import type { Condition, RuleSpec } from '../../src/alerts/evaluate';
import { thresholdAxis, withThreshold } from '../../src/alerts/rule-thresholds';

const rule = (conditions: Condition[], min_duration_s = 0): RuleSpec => ({ match: 'all', conditions, schedule: null, min_duration_s, cooldown_s: 0 });
const none = new Set<string>();
const values = (r: RuleSpec, digital = none): number[] | undefined => thresholdAxis(r, digital)?.values;
const sensor = (value: number, name = 'Түлш'): Condition => ({ type: 'sensor', name, op: 'below', value });

describe('thresholdAxis', () => {
  it('хурд: хоёр талын аравтууд, захын утганд цөөн', () => {
    expect(values(rule([{ type: 'stopped' }, { type: 'speed', over_kmh: 80 }]))).toEqual([60, 70, 80, 90, 100]);
    expect(values(rule([{ type: 'speed', over_kmh: 85 }]))).toEqual([70, 80, 85, 90, 100]);
    expect(values(rule([{ type: 'speed', over_kmh: 5 }]))).toEqual([5, 10, 20]);
    expect(values(rule([{ type: 'speed', over_kmh: 300 }]))).toEqual([240, 250, 300]);
  });

  it('мэдрэгч: утгын 10% орчмын алхам, сөрөг ба тэг', () => {
    expect(values(rule([sensor(-18)]))).toEqual([-22, -20, -18, -16, -14]);
    expect(values(rule([sensor(0)]))).toEqual([-2, -1, 0, 1, 2]);
    expect(values(rule([sensor(0.3)]))).toEqual([0.26, 0.28, 0.3, 0.32, 0.34]);
    expect(values(rule([sensor(1000)]))).toEqual([800, 900, 1000, 1100, 1200]);
  });

  it('тийм/үгүй мэдрэгчийн хязгаар биш, үргэлжлэх хугацаа', () => {
    const r = rule([sensor(0.5, 'Хаалга')], 300);
    expect(thresholdAxis(r, new Set(['хаалга']))).toEqual({ kind: 'duration', condition: null, current: 300, values: [60, 180, 300, 600, 1200] });
  });

  it('яаралтай ба холболт тасрах дүрэмд байхгүй', () => {
    expect(thresholdAxis(rule([{ type: 'sos' }]), none)).toBeNull();
    expect(thresholdAxis(rule([{ type: 'offline', moving_min: 15, stopped_min: 60 }]), none)).toBeNull();
  });

  it('зөвхөн өөрийн нөхцөлийг солино', () => {
    const r = rule([{ type: 'stopped' }, sensor(10)]);
    const axis = thresholdAxis(r, none);
    expect(axis && withThreshold(r, axis, 12)).toEqual(rule([{ type: 'stopped' }, sensor(12)]));
  });
});
