import { createServer } from 'node:net';
import { describe, expect, it } from 'vitest';
import { anyBroker, metricMax, type Probes, serviceStatus } from '../../src/health/service-status';

const ok = () => Promise.resolve('');
const bad = () => Promise.reject(new Error('унасан'));
const all: Probes = { database: ok, clickhouse: ok, valkey: ok, centrifugo: ok, kafka: ok, gateway: ok, stream: ok, alerts: ok, notify: ok, reports: ok };
const lag = (group: string, n: number) => () => Promise.resolve(`stream_consumer_lag_records{group="${group}",service="stream"} ${n}.0\n`);
const changed = async (p: Partial<Probes>) => Object.fromEntries(Object.entries(await serviceStatus({ ...all, ...p })).filter(([, s]) => s !== 'ok'));

describe('serviceStatus', () => {
  it('бүгд хэвийн', async () => {
    expect(await changed({})).toEqual({});
  });
  it('сан бүр унахад docs/12-ын дагуу нөлөөлнө', async () => {
    expect(await changed({ database: bad })).toEqual({ data: 'down', alerts: 'down', messages: 'down', reports: 'down' });
    expect(await changed({ clickhouse: bad })).toEqual({ history: 'down', reports: 'down' });
    expect(await changed({ valkey: bad })).toEqual({ location: 'slow' });
    expect(await changed({ centrifugo: bad })).toEqual({ location: 'slow' });
    expect(await changed({ kafka: bad })).toEqual({ location: 'down', devices: 'down', alerts: 'down' });
  });
  it('процесс бүр унахад', async () => {
    expect(await changed({ gateway: bad })).toEqual({ devices: 'down' });
    expect(await changed({ stream: bad })).toEqual({ location: 'down', history: 'slow' });
    expect(await changed({ alerts: bad })).toEqual({ alerts: 'down' });
    expect(await changed({ notify: bad })).toEqual({ messages: 'down' });
    expect(await changed({ reports: bad })).toEqual({ reports: 'down' });
  });
  it('хоцрогдол, дараалал', async () => {
    expect(await changed({ stream: lag('nomada-stream-centrifugo', 20_001) })).toEqual({ location: 'slow' });
    expect(await changed({ stream: lag('nomada-stream-clickhouse', 20_001) })).toEqual({ history: 'slow' });
    expect(await changed({ stream: lag('nomada-stream-centrifugo', 20_000) })).toEqual({});
    expect(await changed({ alerts: lag('nomada-alerts-sink', 90_000) })).toEqual({ alerts: 'slow' });
    expect(await changed({ notify: () => Promise.resolve('notify_oldest_due_seconds{channel="email"} 0\nnotify_oldest_due_seconds{channel="push"} 301\n') })).toEqual({ messages: 'slow' });
    expect(await changed({ reports: () => Promise.resolve('reports_oldest_queued_seconds 601\n') })).toEqual({ reports: 'slow' });
  });
  it('тохируулаагүй процесс «тодорхойгүй», харин мэдэгдэж буй саатлыг далдлахгүй', async () => {
    expect(await changed({ kafka: null, stream: null, gateway: null })).toEqual({ location: 'unknown', devices: 'unknown', history: 'unknown' });
    expect(await changed({ stream: null, valkey: bad })).toMatchObject({ location: 'slow' });
  });
});

describe('metricMax', () => {
  it('нэр яг таарсан мөр, шошгоор', () => {
    const m = '# TYPE a gauge\na{g="x"} 5\na{g="y"} 9\na_total 99\na{g="x"} NaN\n';
    expect(metricMax(m, 'a')).toBe(9);
    expect(metricMax(m, 'a', 'g="x"')).toBe(5);
    expect(metricMax(m, 'b')).toBe(0);
  });
});

describe('anyBroker', () => {
  it('нэг нь ажиллавал болно, бүгд унавал алдаа', async () => {
    const s = createServer().listen(0, '127.0.0.1');
    await new Promise((r) => s.once('listening', r));
    const port = (s.address() as { port: number }).port;
    await expect(anyBroker(`127.0.0.1:1, 127.0.0.1:${port}`)()).resolves.toBeUndefined();
    s.close();
    await expect(anyBroker('127.0.0.1:1')()).rejects.toThrow();
  });
});
