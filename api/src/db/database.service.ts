import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Pool, QueryConfig } from 'pg';
import { currentActor } from '../common/actor';
import { assertSafeLoginRole } from './login-role';
import { withTenant, type TenantTx, type WithTenantOptions } from './with-tenant';

export const DB_POOL = Symbol('DB_POOL');
export const DB_TENANT_OPTIONS = Symbol('DB_TENANT_OPTIONS');

const PING_CACHE_MS = 2_000;
const PING_TIMEOUT_MS = 1_000;

@Injectable()
export class DatabaseService implements OnApplicationBootstrap, OnModuleDestroy {
  // ES private (#): TS-ийн `private`-ийг db['pool']-оор тойрч болдог (security-auditor №5).
  readonly #pool: Pool;
  readonly #options: WithTenantOptions;
  #lastPing: { at: number; result: Promise<void> } | undefined;

  constructor(@Inject(DB_POOL) pool: Pool, @Inject(DB_TENANT_OPTIONS) options: WithTenantOptions) {
    this.#pool = pool;
    this.#options = options;
  }

  /** Login role аюулгүй биш бол апп эхлэхгүй (login-role.ts). */
  async onApplicationBootstrap(): Promise<void> {
    await assertSafeLoginRole(this.#pool, this.#options.appRole);
  }

  /** Санд хандах ганц зам. Асуулгад tenant_id шүүлтүүрийг бас бичнэ (docs/15: RLS = хамгаалалт, шүүлтүүр = хурд). */
  withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return withTenant(this.#pool, tenantId, fn, { ...this.#options, actor: currentActor() });
  }

  /**
   * Readiness: холболт л шалгана, ямар ч хүснэгт уншихгүй. Нэвтрэлтгүй endpoint-оос дуудагддаг тул
   * үр дүнг 2 сек хадгалж (зэрэгцээ дуудлага нэг асуулгыг хуваалцана), 1 сек-ийн timeout-тай (security-auditor №3).
   */
  ping(): Promise<void> {
    const now = Date.now();
    if (this.#lastPing && now - this.#lastPing.at < PING_CACHE_MS) return this.#lastPing.result;
    // @types/pg-д query_timeout талбар алга; pg Client үүнийг асуулга бүрээр уншдаг.
    const query: QueryConfig & { query_timeout: number } = { text: 'SELECT 1', query_timeout: PING_TIMEOUT_MS };
    const result = this.#pool.query(query).then(() => undefined);
    this.#lastPing = { at: now, result };
    return result;
  }

  /** `/metrics`: холболт хүрэлцэж байгаа эсэх. */
  poolStats(): { totalCount: number; idleCount: number; waitingCount: number } {
    const { totalCount, idleCount, waitingCount } = this.#pool;
    return { totalCount, idleCount, waitingCount };
  }

  async onModuleDestroy(): Promise<void> {
    await this.#pool.end();
  }
}
