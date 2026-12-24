// ClickHouse HTTP (8123) — зөвхөн унших асуулга. Параметрийг `{name:Type}` хэлбэрээр серверт дамжуулна
// (SQL-д утга залгахгүй). Хүсэлт бүр timeout-той (CLAUDE.md), `readonly=2` + `max_execution_time`.
// Асуулга бүр tenant_id + ACL-ээр шүүсэн unit_id-аар хязгаарлагдах нь дуудагчийн үүрэг.
import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';

export const CLICKHOUSE_OPTIONS = Symbol('CLICKHOUSE_OPTIONS');

/** Харилцагчийн API (CLICKHOUSE_*) ба админ API (ADMIN_CLICKHOUSE_*) өөр хэрэглэгчээр холбогдоно. */
export interface ClickHouseOptions {
  url: string;
  database: string;
  user: string;
  password: string;
  timeoutMs: number;
}

/** ClickHouse хүрэхгүй, алдаа буцаасан эсвэл хариу таарахгүй — дуудагч 503 болгоно. */
export class ClickHouseUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('ClickHouse боломжгүй', options);
    this.name = 'ClickHouseUnavailableError';
  }
}

@Injectable()
export class ClickHouseClient {
  constructor(@Inject(CLICKHOUSE_OPTIONS) private readonly opts: ClickHouseOptions) {}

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

  /** Түүхий хариу (`FORMAT RowBinary` г.м.): олон сая мөрийг JSON-гүй уншина. `signal` — гаднаас цуцлах. */
  async bytes(sql: string, params: Readonly<Record<string, string>>, signal?: AbortSignal): Promise<Buffer> {
    const url = new URL(this.opts.url);
    url.searchParams.set('database', this.opts.database);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(`param_${name}`, value);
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
      if (!res.ok) throw new Error(`ClickHouse HTTP ${String(res.status)}: ${body.toString('utf8', 0, 200)}`);
      return body;
    } catch (err) {
      throw new ClickHouseUnavailableError({ cause: err });
    }
  }
}

/** Асуулгын параметрийг ClickHouse TSV-ийн дүрмээр задалдаг: `\` нь тусгай тэмдэгт. */
export const escapeParam = (v: string): string => v.replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\n/g, '\\n');
