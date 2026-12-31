import { loadLevel, loadText } from '@/alerts/rule-load';
import { describe, expect, it } from 'vitest';
import {
  addable,
  conditionText,
  daysText,
  durationText,
  missingSensors,
  newCondition,
  ruleText,
  sensorError,
  TEMPLATES,
  toLogic,
  validate,
  verdict,
  advisedThreshold,
  applyThreshold,
  thresholdText,
  withConditions,
} from '@/alerts/rule-form';
import {
  createRule,
  listRules,
  type Preview,
  previewRule,
  type RuleInput,
  type RuleSensor,
  updateRule,
} from '@/alerts/rules-api';

const speed = TEMPLATES[0]?.rule as RuleInput;

describe('validate', () => {
  it('геозон, мэдрэгчтэйгээс бусад загвар шууд хадгалагдахад бэлэн', () => {
    for (const t of TEMPLATES) {
      expect(validate(t.rule), t.key).toEqual(
        t.key === 'sensor'
          ? { sensor: 'Мэдрэгч сонгоно уу' }
          : t.rule.conditions.some((c) => c.type === 'geofence')
            ? { geofence: 'Геозон эсвэл бүлэг сонгоно уу' }
            : {},
      );
    }
  });
  it('хоосон хурд, хүрээ, өдөр, цаг, нэр', () => {
    const bad: RuleInput = {
      ...speed,
      name: ' ',
      conditions: [{ type: 'speed', over_kmh: NaN }],
      scope: { all: false, unit_ids: [], group_ids: [] },
      schedule: [{ days: [], from: '08:00', to: '18:00' }],
    };
    expect(Object.keys(validate(bad)).sort()).toEqual(['name', 'schedule', 'scope', 'speed']);
    expect(validate({ ...speed, schedule: [{ days: [1], from: '', to: '18:00' }] })).toHaveProperty('schedule');
    expect(validate({ ...speed, cooldown_s: NaN })).toHaveProperty('duration');
    expect(validate({ ...speed, conditions: [] })).toHaveProperty('conditions');
  });
});

describe('нөхцөл хослуулах', () => {
  it('холболт тасрах ганцаараа, хуваарь, хугацаагүй', () => {
    const r = withConditions({ ...speed, schedule: [{ days: [1], from: '08:00', to: '18:00' }] }, [
      newCondition('offline'),
    ]);
    expect(r).toMatchObject({ schedule: null, min_duration_s: 0, cooldown_s: 900 });
    expect(addable(r.conditions)).toEqual([]);
    expect(addable(speed.conditions)).not.toContain('offline');
    expect(addable([])).toContain('offline');
    expect(validate({ ...r, conditions: [{ type: 'offline', moving_min: 2, stopped_min: 60 }] })).toHaveProperty(
      'offline',
    );
  });
  it('SOS, тэжээл: хүлээлгэхгүй', () => {
    expect(withConditions(speed, [newCondition('sos')])).toMatchObject({ min_duration_s: 0, cooldown_s: 0 });
    expect(withConditions(speed, [...speed.conditions, newCondition('power_cut')]).cooldown_s).toBe(0);
  });
});

describe('тайлбар', () => {
  it('дүрэм', () => {
    expect(ruleText(speed)).toBe('80 км/ц-ээс хурдан · 30 сек үргэлжилбэл');
    expect(
      ruleText({
        ...speed,
        match: 'any',
        conditions: [
          newCondition('stopped'),
          { type: 'geofence', state: 'outside', geofence_ids: ['a'], geofence_group_ids: ['b'] },
        ],
        min_duration_s: 0,
        schedule: [{ days: [7, 6], from: '22:00', to: '06:00' }],
      }),
    ).toBe('Зогссон эсвэл 1 геозон, 1 бүлэг геозон: гадна · Амралтын өдөр 22:00–06:00');
  });
  it('хугацаа, өдөр', () => {
    expect([0, 45, 90, 3600, 5400].map(durationText)).toEqual([
      '0 сек',
      '45 сек',
      '1 мин 30 сек',
      '1 цаг',
      '1 цаг 30 мин',
    ]);
    expect(
      [
        [1, 2, 3, 4, 5, 6, 7],
        [5, 4, 3, 2, 1],
        [3, 1],
      ].map(daysText),
    ).toEqual(['Өдөр бүр', 'Ажлын өдөр', 'Да, Лх']);
  });
});

describe('verdict', () => {
  const p = (alerts_total: number, units_checked: number): Preview => ({
    from: '2026-12-01T00:00:00Z',
    to: '2026-12-08T00:00:00Z',
    units_total: 5,
    units_checked,
    units_without_ignition: 0,
    units_without_sensor: 0,
    alerts_total,
    thresholds: null,
    units: [],
    examples: [],
  });
  it('нэг машинд өдөрт 3-аас их бол хэт олон; тооцсон машингүй бол дүгнэлтгүй', () => {
    expect(verdict(p(42, 2))).toEqual({ perDay: 6, noisy: false });
    expect(verdict(p(43, 2))?.noisy).toBe(true);
    expect(verdict(p(0, 0))).toBeNull();
  });
});

describe('мэдрэгч', () => {
  const low = { type: 'sensor', name: 'Хүчдэл', op: 'below', value: 22 } as const;
  const volt: RuleSensor = { name: 'хүчдэл', kind: 'voltage', units_of_measure: ['В'], unit_count: 2 };
  const door: RuleSensor = { name: 'Хаалга', kind: 'digital', units_of_measure: [''], unit_count: 1 };
  const rule = (...conditions: RuleInput['conditions']): RuleInput => ({ ...speed, conditions });
  it('давтаж нэмж болно, гэхдээ нийт 5 нөхцөл', () => {
    expect(addable([low])).toContain('sensor');
    expect(addable([low, low, low, low, low])).toEqual([]);
  });
  it('шалгалт: сонгоогүй, хязгааргүй, нэг чиглэлд давхардсан', () => {
    expect(validate(rule({ ...low, name: '' })).sensor).toContain('сонгоно');
    expect(validate(rule({ ...low, value: NaN })).sensor).toContain('тоогоор');
    expect(validate(rule(low, { ...low, name: 'ХҮЧДЭЛ' })).sensor).toContain('хоёр удаа');
    expect(validate(rule(low, { ...low, op: 'above', value: 30 })).sensor).toBeUndefined();
  });
  it('алдаа зөвхөн буруу нөхцөл дээрээ гарна', () => {
    const empty = { ...low, name: '' };
    expect([low, empty].map((c) => sensorError(c, [low, empty]))).toEqual([undefined, 'Мэдрэгч сонгоно уу']);
  });
  it('тайлбар: нэгж, тийм/үгүй; дутуу мэдрэгч', () => {
    expect(conditionText(low, [volt])).toBe('«Хүчдэл» < 22 В');
    expect(conditionText({ ...low, op: 'above', value: -18 })).toBe('«Хүчдэл» > −18');
    expect(conditionText({ ...low, name: 'Хаалга', op: 'above', value: 0.5 }, [door])).toBe('«Хаалга»: тийм');
    expect(missingSensors(rule(low, { ...low, name: 'Түлш' }), [volt])).toEqual(['Түлш']);
  });
});

describe('дүрмийн ачаалал', () => {
  it('түвшин, текст', () => {
    const at = (cost: number, limit = 1000) => loadLevel({ cost, limit });
    expect([at(0), at(799), at(800), at(999), at(1000), at(0, 0)]).toEqual([
      'ok',
      'ok',
      'near',
      'near',
      'over',
      'over',
    ]);
    expect(loadText({ cost: 12345, limit: 20000 })).toBe('12 345 / 20 000');
  });
});

describe('API', () => {
  const saved = { id: 'r1', version: 2, can_edit: true, ...speed };
  const server = (body: unknown, status = 200) => {
    const seen: { url: string; method: string; body: unknown }[] = [];
    const fetchFn: typeof fetch = (input, init) => {
      seen.push({
        url: input as string,
        method: init?.method ?? 'GET',
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
      });
      return Promise.resolve(new Response(JSON.stringify(body), { status }));
    };
    return { seen, fetchFn };
  };
  it('жагсаалт, үүсгэх, хувилбартай засах, турших', async () => {
    const list = server({ data: [saved] });
    expect(await listRules(list.fetchFn)).toMatchObject({ data: [{ cost: null }], load: null }); // хуучин API
    const one = server(saved);
    await createRule(speed, one.fetchFn);
    await updateRule({ id: 'r1', version: 2 }, { enabled: false }, one.fetchFn);
    expect(one.seen).toEqual([
      { url: '/api/v1/alert-rules', method: 'POST', body: speed },
      { url: '/api/v1/alert-rules/r1', method: 'PATCH', body: { version: 2, enabled: false } },
    ]);
    const test = server({}, 429);
    await expect(previewRule(toLogic(speed), test.fetchFn)).rejects.toMatchObject({ status: 429 });
    expect(Object.keys(test.seen[0]?.body as object)).not.toContain('name');
  });
  it('409: серверийн тайлбарыг харуулна', async () => {
    const { fetchFn } = server({ detail: 'Дүрмийг өөр хүн өөрчилсөн байна' }, 409);
    await expect(updateRule({ id: 'r1', version: 1 }, {}, fetchFn)).rejects.toThrow('өөр хүн');
  });
});

describe('босго зөвлөгч', () => {
  const preview = (alerts: number[], at: number): Preview => ({
    from: '2026-12-01T00:00:00Z',
    to: '2026-12-08T00:00:00Z',
    units_total: 1,
    units_checked: 1,
    units_without_ignition: 0,
    units_without_sensor: 0,
    alerts_total: alerts[at] ?? 0,
    thresholds: {
      kind: 'speed',
      condition: 0,
      current: 60 + at * 10,
      options: alerts.map((n, i) => ({ value: 60 + i * 10, alerts: n })),
    },
    units: [],
    examples: [],
  });
  it('хэт олон үед л, олон биш хамгийн ойрын хязгаарыг санал болгоно', () => {
    expect(advisedThreshold(preview([90, 60, 40, 21, 2], 2))).toBe(90);
    expect(advisedThreshold(preview([90, 60, 20, 5, 2], 2))).toBeNull();
    expect(advisedThreshold(preview([90, 60, 50, 40, 30], 2))).toBeNull();
    expect(advisedThreshold({ ...preview([90], 0), thresholds: null })).toBeNull();
  });

  it('зөвхөн өөрийн нөхцөл, эсвэл үргэлжлэх хугацааг солино', () => {
    const rule: RuleInput = {
      ...speed,
      conditions: [{ type: 'stopped' }, { type: 'sensor', name: 'Хөргүүр', op: 'above', value: -18 }],
    };
    const x = { kind: 'sensor', condition: 1, current: -18, options: [] } as const;
    expect(applyThreshold(rule, { ...x, options: [] }, -16).conditions).toEqual([
      { type: 'stopped' },
      { type: 'sensor', name: 'Хөргүүр', op: 'above', value: -16 },
    ]);
    const sensors = [{ name: 'хөргүүр', kind: 'temperature' as const, units_of_measure: ['°C'], unit_count: 1 }];
    expect(thresholdText(rule, { ...x, options: [] }, -16, sensors)).toBe('−16 °C');
    const d = { kind: 'duration' as const, condition: null, current: 0, options: [] };
    expect(applyThreshold(rule, d, 300)).toEqual({ ...rule, min_duration_s: 300 });
    expect([0, 300].map((v) => thresholdText(rule, d, v, []))).toEqual(['шууд', '5 мин']);
  });
});
