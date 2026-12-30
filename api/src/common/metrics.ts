import type { FastifyAdapter } from '@nestjs/platform-fastify';
import { createServer, type Server, type ServerResponse } from 'node:http';
import { monitorEventLoopDelay } from 'node:perf_hooks';

// Prometheus-ийн хэмжүүр (docs/18-slo.md). Шошгод байгууллага, хэрэглэгч, id хэзээ ч орохгүй: замын загвар л орно.

/** Prometheus 3 `le`-г үргэлж `5.0` хэлбэрт оруулдаг: дүрэм, тест бүгд үүнийг бичнэ. */
const le = (bound: number): string => (Number.isInteger(bound) ? `${String(bound)}.0` : String(bound));
const escape = (v: string): string => v.replace(/[\\"\n]/g, (c) => (c === '\n' ? '\\n' : `\\${c}`));
const labels = (names: readonly string[], values: readonly string[]): string =>
  names.map((n, i) => `${n}="${escape(values[i] ?? '')}"`).join(',');

export class Counter {
  readonly #rows = new Map<string, { values: readonly string[]; n: number }>();
  constructor(
    private readonly name: string,
    private readonly names: readonly string[],
  ) {}
  /** 0-ээс эхлүүлнэ: шууд 1 гэж гарч ирсэн цувааны анхны өсөлтийг Prometheus тоолдоггүй. */
  declare(...values: string[]): this {
    this.#row(values);
    return this;
  }
  inc(...values: string[]): void {
    this.#row(values).n += 1;
  }
  #row(values: readonly string[]): { n: number } {
    const key = values.join('\n');
    const row = this.#rows.get(key) ?? { values, n: 0 };
    this.#rows.set(key, row);
    return row;
  }
  lines(): string[] {
    return [`# TYPE ${this.name} counter`, ...[...this.#rows.values()].map((r) => `${this.name}{${labels(this.names, r.values)}} ${String(r.n)}`)];
  }
}

export class Histogram {
  readonly #rows = new Map<string, { buckets: number[]; sum: number; count: number }>();
  constructor(
    private readonly name: string,
    private readonly label: string,
    private readonly bounds: readonly number[],
  ) {}
  /** Эхний хэмжилт хүртэл ч 0 гэж харагдана: үгүй бол Prometheus анхны өсөлтийг тоолохгүй. */
  declare(value: string): void {
    if (!this.#rows.has(value)) this.#rows.set(value, { buckets: this.bounds.map(() => 0), sum: 0, count: 0 });
  }
  observe(value: string, seconds: number): void {
    this.declare(value);
    const row = this.#rows.get(value);
    if (!row) return;
    row.sum += seconds;
    row.count += 1;
    this.bounds.forEach((b, i) => {
      if (seconds <= b) row.buckets[i] = (row.buckets[i] ?? 0) + 1;
    });
  }
  lines(): string[] {
    const out = [`# TYPE ${this.name} histogram`];
    for (const [value, r] of this.#rows) {
      const l = labels([this.label], [value]);
      this.bounds.forEach((b, i) => out.push(`${this.name}_bucket{${l},le="${le(b)}"} ${String(r.buckets[i] ?? 0)}`));
      out.push(`${this.name}_bucket{${l},le="+Inf"} ${String(r.count)}`, `${this.name}_sum{${l}} ${String(r.sum)}`, `${this.name}_count{${l}} ${String(r.count)}`);
    }
    return out;
  }
}

/** Клиент хариу хүлээж чадалгүй салсан хүсэлт үүнээс удаан бол манай алдаа (вэбийн API_TIMEOUT_MS 10 с). */
const HUNG_MS = 5_000;
/** Хүний, гадны системийн хүсэлт биш: SLO-г худал сайжруулна. */
const PROBES = new Set(['/healthz', '/v1/service-status']);

export class HttpMetrics {
  readonly requests = new Counter('api_requests_total', ['method', 'route', 'code']);
  /** SLO (docs/18-slo.md): хаягаар задлаагүй тул анхны алдаа ч тоологдоно. */
  readonly slo = new Counter('api_slo_requests_total', ['result']).declare('ok').declare('error');
  readonly duration = new Histogram('api_request_duration_seconds', 'area', [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10]);

  attach(adapter: FastifyAdapter): void {
    // onResponse биш: хандлага гацаад клиент салсан үед Fastify onResponse дууддаггүй, яг тэр нь хамгийн муу саатал.
    adapter.getInstance().addHook('onRequest', (req, reply, done) => {
      const started = performance.now();
      reply.raw.once('close', () => {
        // Биеэ илгээж дуусаагүй салсан (сүлжээ муу утас зураг илгээх) нь манай саатал биш.
        this.#record(req.method, req.routeOptions.url ?? 'unknown', reply.raw, req.raw.complete ? performance.now() - started : 0);
      });
      done();
    });
  }

  #record(method: string, route: string, res: ServerResponse, ms: number): void {
    if (PROBES.has(route)) return;
    // Хариу эхлэхээс өмнө салсан бол статус нь худал 200 үлддэг.
    const code = res.headersSent ? String(res.statusCode) : ms >= HUNG_MS ? 'timeout' : 'aborted';
    this.requests.inc(method, route, code);
    if (code === 'aborted') return;
    this.slo.inc(code === 'timeout' || code.startsWith('5') ? 'error' : 'ok');
    this.duration.observe(areaOf(route), ms / 1000);
  }
}

/** `/v1/units/:id/track` → `units`. Замын загвараас авдаг тул тоо нь хязгаартай. */
export const areaOf = (route: string): string => /^\/v1\/([a-z-]+)/.exec(route)?.[1] ?? 'other';

export interface PoolGauge {
  totalCount: number;
  idleCount: number;
  waitingCount: number;
}
const gauge = (name: string, value: number): string[] => [`# TYPE ${name} gauge`, `${name} ${String(value)}`];

/** Хэмжигчийн өөрийн алхам: хэмжилтэд орсон байдаг тул хасна. */
const LOOP_MS = 20;

/** Нийтийн портоос тусдаа сонсоно: хэмжүүр гадагш гарахгүй. */
export async function startMetrics(o: { http: HttpMetrics; pool: () => PoolGauge; port: number; host: string }): Promise<Server> {
  const loop = monitorEventLoopDelay({ resolution: LOOP_MS });
  loop.enable();
  const server = createServer((req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    const pool = o.pool();
    const lines = [
      ...o.http.slo.lines(),
      ...o.http.requests.lines(),
      ...o.http.duration.lines(),
      ...gauge('api_eventloop_delay_p99_seconds', Math.max(0, loop.count > 0 ? loop.percentile(99) / 1e9 - LOOP_MS / 1000 : 0)),
      ...gauge('api_db_pool_connections', pool.totalCount),
      ...gauge('api_db_pool_idle', pool.idleCount),
      ...gauge('api_db_pool_waiting', pool.waitingCount),
      ...gauge('api_resident_memory_bytes', process.memoryUsage.rss()),
    ];
    // Уншилт хоорондын хамгийн удаан саатал: хуучин оргил үлдэхгүй.
    loop.reset();
    res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' }).end(`${lines.join('\n')}\n`);
  });
  server.on('close', () => loop.disable());
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(o.port, o.host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  return server;
}
