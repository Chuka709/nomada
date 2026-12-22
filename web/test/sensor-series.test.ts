import { describe, expect, it, vi } from 'vitest';
import { loadSeries, type SeriesPoint } from '@/messages/messages-api';
import { sensorChart, sensorLabel, sensorValue, sortSensors, valueAt } from '@/track/sensor-series';

const p = (t: number, last: number, min = last, max = last): SeriesPoint => ({ t, min, max, last });

describe('sensorChart', () => {
  it('шаталсан шугам: цагаар x, утгаар y; төгсгөл хүртэл үргэлжилнэ', () => {
    const c = sensorChart([p(0, 0), p(50, 10)], 0, 100, 100, 12);
    expect(c).toEqual({ line: 'M0.0 11.0 H50.0 V1.0 H100', band: '', min: 0, max: 10 });
  });
  it('хэсэг доторх огцом уналт алдагдахгүй: хүрээ ба босоо зураас', () => {
    const c = sensorChart([p(0, 28), p(50, 28, 8, 28)], 0, 100, 100, 12);
    expect([c.min, c.max, c.band]).toEqual([8, 28, 'M50.0 11.0 V1.0']);
  });
  it('тогтмол утга голд, хоосон цуваа алдаа өгөхгүй', () => {
    expect(sensorChart([p(0, 5)], 0, 100, 100, 12).line).toBe('M0.0 6.0 H100');
    expect(sensorChart([], 0, 100, 100, 12).line).toBe('');
  });
});

describe('valueAt', () => {
  it('өмнөх бичлэгийн утга; эхний бичлэгээс өмнө null', () => {
    const s = [p(10, 1), p(20, 0), p(30, 3)];
    expect([9, 10, 19, 20, 29, 30, 999].map((t) => valueAt(s, t))).toEqual([null, 1, 1, 0, 0, 3, 3]);
  });
});

describe('нэршил', () => {
  it('танигдсан нэр эхэнд, io_* дугаараар', () => {
    expect(sortSensors(['io_16', 'io_9', 'sat', 'pwr_ext'])).toEqual(['pwr_ext', 'sat', 'io_9', 'io_16']);
  });
  it('нэгж, хөвөгч таслалын сүүл', () => {
    expect(sensorValue('pwr_ext', 23.452000000000002)).toBe('23.452 В');
    expect(sensorValue('io_16', 226651647)).toBe('226651647');
    expect([sensorLabel('gsm'), sensorLabel('io_16')]).toEqual(['GSM дохио', 'io_16']);
  });
});

it('loadSeries: нэрийг кодолж илгээнэ, цагийг мс болгоно', async () => {
  const fetchFn = vi.fn(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({ name: 'a&b', data: [{ time: '2026-12-10T00:00:00.000Z', min: 1, max: 2, last: 2 }] }),
      ),
    ),
  );
  const range = { from: new Date(0), to: new Date(1000) };
  const s = await loadSeries('u', range, 'a&b', { fetchFn: fetchFn as unknown as typeof fetch });
  expect(s).toEqual([{ t: Date.UTC(2026, 11, 10), min: 1, max: 2, last: 2 }]);
  expect(fetchFn).toHaveBeenCalledWith(
    expect.stringMatching(/^\/api\/v1\/units\/u\/messages\/series\?/),
    expect.anything(),
  );
  expect(fetchFn).toHaveBeenCalledWith(expect.stringContaining('name=a%26b&points=500'), expect.anything());
});
