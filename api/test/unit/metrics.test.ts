import { FastifyAdapter } from '@nestjs/platform-fastify';
import type { AddressInfo } from 'node:net';
import { request } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { areaOf, Counter, Histogram, HttpMetrics, startMetrics } from '../../src/common/metrics';
import { dueSince } from '../../src/notify/notifier';
import type { Message } from '../../src/notify/types';

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

describe('Prometheus бичвэр', () => {
  it('histogram: хуримтлагдсан bucket, `le` нь 5.0 хэлбэртэй; хэмжилтгүй шошго 0-оос эхэлнэ', () => {
    const h = new Histogram('d_seconds', 'channel', [0.5, 5]);
    h.declare('push');
    h.observe('email', 0.5);
    h.observe('email', 7);
    expect(h.lines()).toEqual([
      '# TYPE d_seconds histogram',
      'd_seconds_bucket{channel="push",le="0.5"} 0',
      'd_seconds_bucket{channel="push",le="5.0"} 0',
      'd_seconds_bucket{channel="push",le="+Inf"} 0',
      'd_seconds_sum{channel="push"} 0',
      'd_seconds_count{channel="push"} 0',
      'd_seconds_bucket{channel="email",le="0.5"} 1',
      'd_seconds_bucket{channel="email",le="5.0"} 1',
      'd_seconds_bucket{channel="email",le="+Inf"} 2',
      'd_seconds_sum{channel="email"} 7.5',
      'd_seconds_count{channel="email"} 2',
    ]);
  });
  it('шошгын утгыг escape хийнэ', () => {
    const c = new Counter('c_total', ['x']);
    c.inc('a"b\\c\nd');
    expect(c.lines()[1]).toBe('c_total{x="a\\"b\\\\c\\nd"} 1');
  });
  it('замын загвараас хэсэг', () => {
    expect(areaOf('/v1/units/:id/track')).toBe('units');
    expect(areaOf('/v1/api-keys')).toBe('api-keys');
    expect(areaOf('unknown')).toBe('other');
  });
});

describe('HTTP хэмжүүр', () => {
  const start = async () => {
    const http = new HttpMetrics();
    const adapter = new FastifyAdapter();
    http.attach(adapter);
    const app = adapter.getInstance();
    app.get('/v1/units/:id', () => ({ ok: true }));
    app.get('/v1/broken', () => {
      throw new Error('x');
    });
    app.get('/healthz', () => 'ok');
    app.post('/v1/upload', () => 'ok');
    app.get('/v1/hang', () => new Promise(() => undefined));
    await app.listen({ port: 0, host: '127.0.0.1' });
    closers.push(() => app.close());
    const metrics = await startMetrics({ http, pool: () => ({ totalCount: 3, idleCount: 1, waitingCount: 2 }), port: 0, host: '127.0.0.1' });
    closers.push(() => metrics.close());
    const port = (app.server.address() as AddressInfo).port;
    const scrape = async (path = '/metrics') => fetch(`http://127.0.0.1:${String((metrics.address() as AddressInfo).port)}${path}`);
    return { http, port, scrape, get: (p: string) => fetch(`http://127.0.0.1:${String(port)}${p}`) };
  };

  it('замын загвар, статусаар тоолно: id, probe, үл мэдэгдэх зам орохгүй', async () => {
    const { get, scrape } = await start();
    expect(await (await scrape()).text()).toContain('api_slo_requests_total{result="error"} 0');
    await get('/v1/units/019b76f9');
    await get('/v1/units/other?token=secret');
    await get('/v1/broken');
    await get('/healthz');
    await get('/wp-login.php');
    const res = await scrape();
    const text = await res.text();
    expect(res.headers.get('content-type')).toContain('version=0.0.4');
    expect(text).toContain('api_requests_total{method="GET",route="/v1/units/:id",code="200"} 2');
    expect(text).toContain('api_requests_total{method="GET",route="/v1/broken",code="500"} 1');
    expect(text).toContain('api_requests_total{method="GET",route="unknown",code="404"} 1');
    expect(text).toContain('api_request_duration_seconds_count{area="units"} 2');
    expect(text).toContain('api_slo_requests_total{result="ok"} 3');
    expect(text).toContain('api_slo_requests_total{result="error"} 1');
    expect(text).toContain('api_db_pool_waiting 2');
    expect(text).toMatch(/api_eventloop_delay_p99_seconds [\d.e-]+\n/);
    for (const secret of ['019b76f9', 'secret', 'healthz', 'wp-login']) expect(text).not.toContain(secret);
    expect((await scrape('/')).status).toBe(404);
  });

  it('хариу хүлээж чадалгүй салсан: удаан бол timeout, хэрэглэгч шууд хаасан бол aborted; 200 гэж тоолохгүй', async () => {
    const { http, port } = await start();
    const abort = async () => {
      const req = request({ port, host: '127.0.0.1', path: '/v1/hang' });
      req.on('error', () => undefined);
      req.end();
      await new Promise((r) => setTimeout(r, 50));
      req.destroy();
    };
    await abort();
    await vi.waitFor(() => { expect(http.requests.lines().join()).toContain('route="/v1/hang",code="aborted"} 1'); });
    expect(http.duration.lines()).toHaveLength(1);
    const now = performance.now.bind(performance);
    const spy = vi.spyOn(performance, 'now').mockImplementation(now);
    const req = request({ port, host: '127.0.0.1', path: '/v1/hang' });
    req.on('error', () => undefined);
    req.end();
    await new Promise((r) => setTimeout(r, 50));
    spy.mockImplementation(() => now() + 6_000);
    req.destroy();
    await vi.waitFor(() => { expect(http.requests.lines().join()).toContain('route="/v1/hang",code="timeout"} 1'); });
    expect(http.slo.lines().slice(1)).toEqual(['api_slo_requests_total{result="ok"} 0', 'api_slo_requests_total{result="error"} 1']);
    // Биеэ илгээж дуусаагүй байхдаа сүлжээ нь тасарсан утас манай алдаа биш.
    spy.mockImplementation(now);
    const upload = request({ port, host: '127.0.0.1', path: '/v1/upload', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '100' } });
    upload.on('error', () => undefined);
    upload.write('{');
    await new Promise((r) => setTimeout(r, 50));
    spy.mockImplementation(() => now() + 6_000);
    upload.destroy();
    await vi.waitFor(() => { expect(http.requests.lines().join()).toContain('route="/v1/upload",code="aborted"} 1'); });
    spy.mockRestore();
  });
});

it('хүргэлтийн хугацаа: ганц анхааруулгаар; нэгтгэсэн нь зориуд хүлээсэн тул тоологдохгүй', () => {
  const at = new Date('2026-12-30T00:00:00Z');
  const m = (total: number) => ({ total, items: [{ created_at: at }] }) as unknown as Message;
  expect(dueSince(m(1))).toBe(at);
  expect(dueSince(m(3))).toBeNull();
});
