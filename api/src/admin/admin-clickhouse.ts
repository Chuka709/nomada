import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { ClickHouseClient, ClickHouseUnavailableError, type ClickHouseOptions } from '../clickhouse/clickhouse-client';

export const ADMIN_CLICKHOUSE = Symbol('ADMIN_CLICKHOUSE');

const GrantRow = z.record(z.string(), z.string());

/**
 * Админ API-ийн ClickHouse (ADR-0016 §5): эхний асуулгын өмнө `SHOW GRANTS`-аар хэрэглэгч нь ЗӨВХӨН
 * `<db>.undecoded_packets`-ийг уншдагийг шалгана. Илүү эрхтэй (харилцагчийн `gps` г.м.) бол асуулга
 * ажиллуулахгүй — tenant-ийн өгөгдөл (positions, raw_packets) админ API-аар задрахгүй.
 * Boot-д биш: ClickHouse унтарсан ч админ API-ийн бусад хэсэг ажиллана.
 */
export class AdminClickHouseClient extends ClickHouseClient {
  readonly #logger = new Logger('AdminClickHouse');
  readonly #database: string;
  #verified: Promise<void> | undefined;

  constructor(opts: ClickHouseOptions) {
    super(opts);
    this.#database = opts.database;
  }

  override async query<T>(sql: string, params: Readonly<Record<string, string>>, row: z.ZodType<T>): Promise<T[]> {
    this.#verified ??= this.#verify().catch((err: unknown) => {
      // ClickHouse түр унтарсан бол дараагийн хүсэлтэд дахин шалгана.
      this.#verified = undefined;
      throw err;
    });
    await this.#verified;
    return super.query(sql, params, row);
  }

  async #verify(): Promise<void> {
    const rows = await super.query('SHOW GRANTS FORMAT JSONEachRow', {}, GrantRow);
    const grants = rows.flatMap((r) => Object.values(r));
    const allowed = new RegExp(`^GRANT SELECT(\\([^)]*\\))? ON ${this.#database}\\.undecoded_packets TO \\S+$`);
    const bad = grants.filter((g) => !allowed.test(g));
    if (grants.length === 0 || bad.length > 0) {
      this.#logger.error(`ClickHouse хэрэглэгчийн эрх хэт өргөн (ADR-0016): ${bad.join('; ') || 'эрх алга'}`);
      throw new ClickHouseUnavailableError({ cause: new Error('unsafe ClickHouse grants') });
    }
  }
}
