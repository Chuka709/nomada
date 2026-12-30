// ClickHouse HTTP (8123) — зөвхөн унших асуулга. Параметрийг `{name:Type}` хэлбэрээр серверт дамжуулна
// (SQL-д утга залгахгүй). Хүсэлт бүр timeout-той (CLAUDE.md), `readonly=2` + `max_execution_time`.
// Асуулга бүр tenant_id + ACL-ээр шүүсэн unit_id-аар хязгаарлагдах нь дуудагчийн үүрэг.
import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { TenantGate } from './tenant-gate';

export const CLICKHOUSE_OPTIONS = Symbol('CLICKHOUSE_OPTIONS');

/** Харилцагчийн API (CLICKHOUSE_*) ба админ API (ADMIN_CLICKHOUSE_*) өөр хэрэглэгчээр холбогдоно. */
export interface ClickHouseOptions {
  url: string;
  database: string;
  user: string;
  password: string;
  timeoutMs: number;
  /** Нэг байгууллагын зэрэг явах асуулга (энэ процесст). Заагаагүй бол хязгааргүй. */
  perTenant?: number;
}

/** ClickHouse хүрэхгүй, алдаа буцаасан эсвэл хариу таарахгүй — дуудагч 503 болгоно. */
export class ClickHouseUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('ClickHouse боломжгүй', options);
    this.name = 'ClickHouseUnavailableError';
  }
}

/** Хязгаарт хүрсэн: `quota` — байгууллагын цаг/хоногийн хэмжээ, `busy` — зэрэг асуулга, `size` — нэг асуулгын мөр, санах ой. */
export class ClickHouseLimitError extends ClickHouseUnavailableError {
  constructor(
    readonly limit: 'quota' | 'busy' | 'size',
    options?: { cause?: unknown },
  ) {
    super(options);
    this.name = 'ClickHouseLimitError';
  }
}

/** ClickHouse-ийн алдааны дугаар → хязгаар. Серверийн нийт санах ой дүүрсэн (241, «total») нь асуулгын буруу биш. */
function limitOf(code: string | null, message: string): 'quota' | 'size' | null {
  if (code === '201') return 'quota';
  if (code === '158' || (code === '241' && !/\(total\)/.test(message))) return 'size';
  return null;
}

@Injectable()
export class ClickHouseClient {
  readonly #gate: TenantGate | null;

  constructor(@Inject(CLICKHOUSE_OPTIONS) private readonly opts: ClickHouseOptions) {
    this.#gate = opts.perTenant === undefined ? null : new TenantGate(opts.perTenant);
  }

  /** `sql` нь `FORMAT JSONEachRow`-оор төгсөнө; мөр бүрийг `row` схемээр шалгана. */
  async query<T>(sql: string, params: Readonly<Record<string, string>>, row: z.ZodType<T>, signal?: AbortSignal): Promise<T[]> {
    const text = (await this.bytes(sql, params, signal)).toString('utf8');
    const rows: T[] = [];
    for (const line of text.split('\n')) {
      if (!line) continue;
      let parsed;
      try {
        parsed = row.safeParse(JSON.parse(line));
      } catch (err) {
        throw new ClickHouseUnavailableError({ cause: err });
      }
      if (!parsed.success) throw new ClickHouseUnavailableError({ cause: parsed.error });
      rows.push(parsed.data);
    }
    return rows;
  }

  /**
   * Түүхий хариу (`FORMAT RowBinary` г.м.): олон сая мөрийг JSON-гүй уншина. `signal` — гаднаас цуцлах.
   * `params.tenant` нь мөн квотын түлхүүр: байгууллага бүрийн уншсан хэмжээг сервер тусад нь тоолно.
   */
  async bytes(sql: string, params: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<Buffer> {
    const tenant = params['tenant'];
    if (!this.#gate || tenant === undefined) return this.#send(sql, params, signal);
    if (!(await this.#gate.enter(tenant, this.opts.timeoutMs, signal))) {
      throw new ClickHouseLimitError('busy', { cause: new Error('нэг байгууллагын зэрэг асуулга хэтэрсэн') });
    }
    try {
      return await this.#send(sql, params, signal);
    } finally {
      this.#gate.leave(tenant);
    }
  }

  async #send(sql: string, params: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<Buffer> {
    const url = new URL(this.opts.url);
    url.searchParams.set('database', this.opts.database);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(`param_${name}`, value);
    if (params['tenant'] !== undefined) url.searchParams.set('quota_key', params['tenant']);
    // 2: зөвхөн унших, гэхдээ доорх max_execution_time-ийг тохируулж болно (1 нь тохиргоо өөрчлөхийг хориглоно).
    url.searchParams.set('readonly', '2');
    url.searchParams.set('max_execution_time', String(Math.ceil(this.opts.timeoutMs / 1000)));
    // Хариу эхэлсний дараах алдаа 200 статустай ирдэг: дуустал нь буферлэж, алдааг статусаар өгүүлнэ.
    url.searchParams.set('wait_end_of_query', '1');
    const timeout = AbortSignal.timeout(this.opts.timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        body: sql,
        headers: {
          'X-ClickHouse-User': this.opts.user,
          'X-ClickHouse-Key': this.opts.password,
        },
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
      const body = Buffer.from(await res.arrayBuffer());
      if (!res.ok) {
        const cause = new Error(`ClickHouse HTTP ${String(res.status)}: ${body.toString('utf8', 0, 200)}`);
        const limit = limitOf(res.headers.get('x-clickhouse-exception-code'), cause.message);
        throw limit ? new ClickHouseLimitError(limit, { cause }) : cause;
      }
      return body;
    } catch (err) {
      if (err instanceof ClickHouseLimitError) throw err;
      throw new ClickHouseUnavailableError({ cause: err });
    }
  }
}

/** Асуулгын параметрийг ClickHouse TSV-ийн дүрмээр задалдаг: `\` нь тусгай тэмдэгт. */
export const escapeParam = (v: string): string => v.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n');
