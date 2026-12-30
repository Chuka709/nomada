import {
  type CallHandler, type ExecutionContext, Inject, Injectable, Logger, type NestInterceptor, type OnApplicationBootstrap, type OnModuleDestroy,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Observable, tap } from 'rxjs';
import { DatabaseService } from '../db/database.service';
import { API_KEY_READ, cleanIp, type ReadLog, rowsOf } from './api-key';
import type { AuthRequest } from './principal';

const FLUSH_MS = 10_000;
/** Цагийг 15 минутаар бөөрөнхийлнө: аль ч цагийн бүсийн шөнө дунд түүн дээр таардаг тул өдөр нь өөрчлөгдөхгүй. */
const STEP_MS = 900_000;
export const MAX_IPS = 20;

// Өдөр, хугацааг байгууллагын цагийн бүсээр. Ирээдүй рүү асуусан төгсгөл өнөөдрөөр хязгаарлагдана: тэнд өгөгдөл байхгүй.
// Мөрийг эрэмбэлж бичнэ: олон процесс зэрэг нэмэхэд бие биеэ түгжихгүй. Машин нэмэгдээгүй бол массивыг дахин бичихгүй.
const ADD_SQL = `INSERT INTO api_key_reads AS r
    (tenant_id, api_key_id, day, kind, data_from, data_to, first_at, last_at, requests, records, unit_ids, ips)
  SELECT $1::uuid, g.key, g.day, g.kind, g.data_from, g.data_to, to_timestamp(g.first / 1000.0), to_timestamp(g.last / 1000.0), g.n, g.records,
         ARRAY(SELECT DISTINCT u::uuid FROM jsonb_array_elements(g.units) l, jsonb_array_elements_text(l) u ORDER BY 1),
         (ARRAY(SELECT DISTINCT i::inet FROM jsonb_array_elements(g.ips) l, jsonb_array_elements_text(l) i ORDER BY 1))[1:${String(MAX_IPS)}]
    FROM (
      SELECT d.key, d.day, d.kind, CASE WHEN d.data_from IS NOT NULL THEN least(d.data_from, d.day) END AS data_from,
             CASE WHEN d.data_to IS NOT NULL THEN least(d.data_to, d.day) END AS data_to,
             min(d.first) AS first, max(d.last) AS last, sum(d.n) AS n, sum(d.records) AS records, jsonb_agg(d.units) AS units, jsonb_agg(d.ips) AS ips
        FROM (
          SELECT x.*, (to_timestamp(x.first / 1000.0) AT TIME ZONE t.timezone)::date AS day,
                 (to_timestamp(x."from" / 1000.0) AT TIME ZONE t.timezone)::date AS data_from,
                 (to_timestamp((x."to" - 1) / 1000.0) AT TIME ZONE t.timezone)::date AS data_to
            FROM jsonb_to_recordset($2::jsonb) AS x(key uuid, kind text, "from" bigint, "to" bigint, first bigint, last bigint, n bigint, records bigint, units jsonb, ips jsonb)
            JOIN api_keys k ON k.tenant_id = $1 AND k.id = x.key JOIN tenants t ON t.id = k.tenant_id
        ) d GROUP BY 1, 2, 3, 4, 5
    ) g ORDER BY 2, 3, 4, 5, 6
  ON CONFLICT (tenant_id, api_key_id, day, kind, data_from, data_to) DO UPDATE SET
    last_at = greatest(r.last_at, excluded.last_at), requests = r.requests + excluded.requests, records = r.records + excluded.records,
    unit_ids = CASE WHEN r.unit_ids @> excluded.unit_ids THEN r.unit_ids
                    ELSE ARRAY(SELECT unnest(r.unit_ids) UNION SELECT unnest(excluded.unit_ids) ORDER BY 1) END,
    ips = CASE WHEN r.ips @> excluded.ips THEN r.ips
               ELSE (r.ips || ARRAY(SELECT unnest(excluded.ips) EXCEPT SELECT unnest(r.ips)))[1:${String(MAX_IPS)}] END`;

export interface KeyRead {
  key: string;
  kind: string;
  /** Асуусан хугацаа, мс; хугацаагүй бол `null`. */
  from: number | null;
  to: number | null;
  at: number;
  records: number;
  units: readonly string[];
  ip: string;
}
interface Entry {
  key: string;
  kind: string;
  from: number | null;
  to: number | null;
  first: number;
  last: number;
  n: number;
  records: number;
  units: Set<string>;
  ips: Set<string>;
}

/** Түлхүүрээр гарсан өгөгдлийн бүртгэл (ADR-0047). Хүсэлт санг хүлээхгүй: санах ойд нэгтгэж, тогтмол нэмнэ. */
@Injectable()
export class KeyReads implements OnApplicationBootstrap, OnModuleDestroy {
  readonly #log = new Logger('KeyReads');
  #entries = new Map<string, Map<string, Entry>>();
  #timer: NodeJS.Timeout | undefined;
  #running: Promise<void> = Promise.resolve();

  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  onApplicationBootstrap(): void {
    this.#timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.#timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.#timer);
    await this.flush();
  }

  add(tenantId: string, r: KeyRead): void {
    // `to` = одоо гэж асуудаг систем хүсэлт бүрд шинэ бичлэг үүсгэхгүй.
    const from = r.from === null ? null : r.from - (r.from % STEP_MS);
    const to = r.to === null ? null : Math.ceil(r.to / STEP_MS) * STEP_MS;
    this.#merge(tenantId, { key: r.key, kind: r.kind, from, to, first: r.at, last: r.at, n: 1, records: r.records, units: new Set(r.units), ips: new Set([r.ip]) });
  }

  flush(): Promise<void> {
    this.#running = this.#running.then(() => this.#write());
    return this.#running;
  }

  #merge(tenantId: string, e: Entry): void {
    const m = this.#entries.get(tenantId) ?? new Map<string, Entry>();
    this.#entries.set(tenantId, m);
    // Шөнө дундыг давсан багц хоёр өдөрт зөв хуваагдахаар цаг нь түлхүүрт орно.
    const id = [e.key, e.kind, e.from, e.to, Math.floor(e.first / STEP_MS)].join('|');
    const old = m.get(id);
    if (!old) {
      m.set(id, e);
      return;
    }
    old.first = Math.min(old.first, e.first);
    old.last = Math.max(old.last, e.last);
    old.n += e.n;
    old.records += e.records;
    for (const u of e.units) old.units.add(u);
    for (const i of e.ips) if (old.ips.size < MAX_IPS) old.ips.add(i);
  }

  async #write(): Promise<void> {
    const taken = this.#entries;
    this.#entries = new Map();
    for (const [tenantId, m] of taken) {
      const rows = [...m.values()];
      try {
        const json = JSON.stringify(rows.map((e) => ({ ...e, units: [...e.units], ips: [...e.ips] })));
        await this.db.withTenant(tenantId, (tx) => tx.query(ADD_SQL, [tenantId, json]));
      } catch (err) {
        // Дараагийн удаа дахин. Сан унасан үед түлхүүр ч шалгагдахгүй тул хуримтлал өсөхгүй.
        for (const e of rows) this.#merge(tenantId, e);
        this.#log.warn(`API түлхүүрийн уншилтыг бүртгэж чадсангүй: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}

const time = (v: unknown): number | null => {
  const ms = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(ms) ? null : ms;
};

/** `@AllowApiKey('…:read', reads(…))` endpoint-ийн амжилттай хариуг түлхүүрээр дуудсан үед бүртгэнэ. */
@Injectable()
export class KeyReadInterceptor implements NestInterceptor {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(KeyReads) private readonly log: KeyReads,
  ) {}

  intercept(ctx: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (ctx.getType() !== 'http') return next.handle();
    const req = ctx.switchToHttp().getRequest<AuthRequest>();
    const p = req.principal;
    const read = p?.apiKey && this.reflector.get<ReadLog | undefined>(API_KEY_READ, ctx.getHandler());
    if (!p || !read) return next.handle();
    const q = (req.query ?? {}) as { from?: unknown; to?: unknown };
    return next.handle().pipe(
      tap((body: unknown) => {
        this.log.add(p.tenantId, {
          key: p.userId,
          kind: read.kind,
          from: time(q.from),
          to: time(q.to),
          at: Date.now(),
          records: rowsOf(body).length,
          units: read.units(body).filter((u): u is string => typeof u === 'string'),
          ip: cleanIp(req.ip),
        });
      }),
    );
  }
}
