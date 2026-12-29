import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Result, State } from '../src/checks.ts';
import { dayKey, emptyHistory, record, uptime } from '../src/history.ts';

const T0 = Date.parse('2026-12-30T04:00:00Z');
const MIN = 60_000;
const r = (web: State, maintenance: Result['maintenance'] = []): Result => ({ states: { web }, maintenance });
function run(states: State[], from = T0) {
  const h = emptyHistory();
  states.forEach((s, i) => {
    record(h, r(s), from + i * MIN, 60);
  });
  return h;
}

describe('record', () => {
  it('нэг удаагийн тасалдал саатал болохгүй', () => {
    const h = run(['ok', 'down', 'ok']);
    assert.deepEqual(h.outages, []);
    assert.deepEqual(h.days.web, { '2026-12-30': [180, 0, 0] });
  });
  it('хоёр дараалсан бол эхэлсэн цагаасаа тоологдоно, сэргэхэд хаагдана', () => {
    const h = run(['ok', 'down', 'down', 'down', 'ok']);
    assert.deepEqual(h.outages, [{ component: 'web', state: 'down', from: T0 + MIN, to: T0 + 4 * MIN }]);
    assert.deepEqual(h.days.web, { '2026-12-30': [120, 0, 180] });
    assert.equal(h.states.web, 'ok');
  });
  it('удааширснаас унавал нэг саатал, хамгийн хүнд төлөвөөр', () => {
    const h = run(['slow', 'slow', 'down', 'slow']);
    assert.deepEqual(h.outages, [{ component: 'web', state: 'down', from: T0, to: null }]);
    assert.deepEqual(h.days.web, { '2026-12-30': [0, 180, 60] });
  });
  it('мэдэхгүй хугацаа тоологдохгүй, саатлыг хаахгүй', () => {
    const h = run(['down', 'down', 'unknown']);
    assert.equal(h.outages[0]?.to, null);
    assert.deepEqual(h.days.web, { '2026-12-30': [0, 0, 120] });
    assert.equal(h.states.web, 'unknown');
  });
  it('өөрөө зогссон хугацаанд саатал үргэлжилсэн гэж үзэхгүй', () => {
    const h = run(['down', 'down']);
    record(h, r('ok'), T0 + 600 * MIN, 60);
    assert.equal(h.outages[0]?.to, T0 + MIN);
  });
  it('шөнө дунд өдөр солигдоно, 90 хоногоос хуучныг хаяна', () => {
    const h = run(['ok', 'ok'], Date.parse('2026-12-30T15:59:30Z'));
    assert.deepEqual(Object.keys(h.days.web ?? {}), ['2026-12-30', '2026-12-31']);
    h.days.web = { ...h.days.web, '2026-10-02': [60, 0, 0], '2026-10-03': [60, 0, 0] };
    record(h, r('ok'), Date.parse('2026-12-30T16:01:30Z'), 60);
    assert.deepEqual(Object.keys(h.days.web).sort(), ['2026-10-03', '2026-12-30', '2026-12-31']);
  });
  it('API хариугүй үед мэдэж байсан засвар үлдэнэ, дуусмагц алга болно', () => {
    const h = emptyHistory();
    const work = { id: 'a', title: 'Засвар', from: T0, until: T0 + 90 * 1_000 };
    record(h, r('ok', [work]), T0, 60);
    record(h, r('ok', null), T0 + MIN, 60);
    assert.deepEqual(h.maintenance, [work]);
    record(h, r('ok', null), T0 + 2 * MIN, 60);
    assert.deepEqual(h.maintenance, []);
  });
});

it('uptime: удааширсан ч ажилласан, хоосон бол null', () => {
  assert.equal(uptime(undefined), null);
  assert.equal(uptime({ a: [50, 25, 25] }), 75);
});
it('dayKey: Улаанбаатарын өдөр', () => {
  assert.equal(dayKey(Date.parse('2026-12-30T16:00:00Z')), '2026-12-31');
});
