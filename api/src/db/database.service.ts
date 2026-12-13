import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { Pool } from 'pg';
import { withTenant, type TenantTx, type WithTenantOptions } from './with-tenant';

export const DB_POOL = Symbol('DB_POOL');
export const DB_TENANT_OPTIONS = Symbol('DB_TENANT_OPTIONS');

@Injectable()
export class DatabaseService implements OnModuleDestroy {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    @Inject(DB_TENANT_OPTIONS) private readonly options: WithTenantOptions,
  ) {}

  /** Санд хандах ганц зам. Асуулгад tenant_id шүүлтүүрийг бас бичнэ (docs/15: RLS = хамгаалалт, шүүлтүүр = хурд). */
  withTenant<T>(tenantId: string, fn: (tx: TenantTx) => Promise<T>): Promise<T> {
    return withTenant(this.pool, tenantId, fn, this.options);
  }

  /** Readiness: холболт л шалгана, ямар ч хүснэгт уншихгүй. */
  async ping(): Promise<void> {
    await this.pool.query('SELECT 1');
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
