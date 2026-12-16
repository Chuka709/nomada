// ClickHouse HTTP (8123) — зөвхөн унших асуулга. Параметрийг `{name:Type}` хэлбэрээр серверт дамжуулна
// (SQL-д утга залгахгүй). Хүсэлт бүр timeout-той (CLAUDE.md), `readonly=2` + `max_execution_time`.
// Асуулга бүр tenant_id + ACL-ээр шүүсэн unit_id-аар хязгаарлагдах нь дуудагчийн үүрэг.
import { Inject, Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';

/** ClickHouse хүрэхгүй, алдаа буцаасан эсвэл хариу таарахгүй — дуудагч 503 болгоно. */
export class ClickHouseUnavailableError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('ClickHouse боломжгүй', options);
    this.name = 'ClickHouseUnavailableError';
  }
}

@Injectable()
export class ClickHouseClient {
  constructor(@Inject(ENV) private readonly env: Env) {}

  /** `sql` нь `FORMAT JSONEachRow`-оор төгсөнө; мөр бүрийг `row` схемээр шалгана. */
  async query<T>(sql: string, params: Readonly<Record<string, string>>, row: z.ZodType<T>): Promise<T[]> {
    const url = new URL(this.env.CLICKHOUSE_URL);
    url.searchParams.set('database', this.env.CLICKHOUSE_DATABASE);
    for (const [name, value] of Object.entries(params)) url.searchParams.set(`param_${name}`, value);
    // 2: зөвхөн унших, гэхдээ доорх max_execution_time-ийг тохируулж болно (1 нь тохиргоо өөрчлөхийг хориглоно).
    url.searchParams.set('readonly', '2');
    url.searchParams.set('max_execution_time', String(Math.ceil(this.env.CLICKHOUSE_TIMEOUT_MS / 1000)));
    let text: string;
    try {
      const res = await fetch(url, {
        method: 'POST',
        body: sql,
        headers: {
          'X-ClickHouse-User': this.env.CLICKHOUSE_USER,
          'X-ClickHouse-Key': this.env.CLICKHOUSE_PASSWORD,
        },
        signal: AbortSignal.timeout(this.env.CLICKHOUSE_TIMEOUT_MS),
      });
      text = await res.text();
      if (!res.ok) throw new Error(`ClickHouse HTTP ${String(res.status)}: ${text.slice(0, 200)}`);
    } catch (err) {
      throw new ClickHouseUnavailableError({ cause: err });
    }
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
}
