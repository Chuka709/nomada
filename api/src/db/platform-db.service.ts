import { Inject, Injectable, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { Pool, type QueryResultRow } from 'pg';
import { Logger } from '@nestjs/common';
import { assertSafeAdminLogin } from './platform-login';

export const ADMIN_DB_OPTIONS = Symbol('ADMIN_DB_OPTIONS');

export interface AdminDbOptions {
  connectionString: string;
  platformRole: string;
  max: number;
  connectTimeoutMs: number;
  statementTimeoutMs: number;
}

const PING_TIMEOUT_MS = 1_000;
const logger = new Logger('PlatformDb');

/**
 * Админ API-ийн сан: зөвхөн `platform.*` функцийг дуудна (ADR-0016). Tenant-ийн контекст (withTenant) энд
 * хэрэглэгдэхгүй — tenant-ийг функц аргументаар авч, ажилтны эрх ба аудитыг өөрөө шалгана.
 */
@Injectable()
export class PlatformDbService implements OnApplicationBootstrap, OnModuleDestroy {
  readonly #pool: Pool;
  readonly #role: string;

  constructor(@Inject(ADMIN_DB_OPTIONS) options: AdminDbOptions) {
    this.#role = options.platformRole;
    // Postgres-т шууд: timeout-ыг холболтын startup параметрээр (session бүрт) тавина.
    this.#pool = new Pool({
      connectionString: options.connectionString,
      max: options.max,
      connectionTimeoutMillis: options.connectTimeoutMs,
      idleTimeoutMillis: 30_000,
      statement_timeout: options.statementTimeoutMs,
      idle_in_transaction_session_timeout: options.statementTimeoutMs * 2,
      application_name: 'nomada-admin-api',
    });
    this.#pool.on('error', (err: Error & { code?: string }) => {
      // Холболтын мөр, нууц үгийг биш — зөвхөн кодыг.
      logger.warn(`Админ сан: сул холболтын алдаа ${err.code ?? 'unknown'}`);
    });
  }

  async onApplicationBootstrap(): Promise<void> {
    await assertSafeAdminLogin(this.#pool, this.#role);
  }

  async query<T extends QueryResultRow>(text: string, values: unknown[]): Promise<T[]> {
    const { rows } = await this.#pool.query<T>(text, values);
    return rows;
  }

  async ping(): Promise<void> {
    await this.#pool.query({ text: 'SELECT 1', query_timeout: PING_TIMEOUT_MS } as { text: string });
  }

  async onModuleDestroy(): Promise<void> {
    await this.#pool.end();
  }
}
