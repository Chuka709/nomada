import { Controller, Get, Header, Inject } from '@nestjs/common';
import type Redis from 'iovalkey';
import { z } from 'zod';
import { NO_TENANT } from '../auth/auth.guard';
import { Public } from '../auth/principal';
import { ClickHouseClient } from '../clickhouse/clickhouse-client';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { DatabaseService } from '../db/database.service';
import { VALKEY } from '../valkey/valkey.module';
import { anyBroker, getText, healthyMetrics, type Service, serviceStatus, type State } from './service-status';

const CACHE_MS = 10_000;
// Бүх байгууллагад адил, нууц биш: ноорог, товлосныг RLS нуудаг. Дууссаныг харуулахгүй.
const MAINTENANCE_SQL = `SELECT a.id::text, a.title, a.work_from, a.until FROM app.announcements a
   WHERE a.kind = 'maintenance' AND a.until > now() ORDER BY a.work_from, a.id LIMIT 5`;

export interface ServiceStatusView {
  checked_at: Date;
  services: Record<Service, State>;
  /** `null` — сан хариулаагүй тул мэдэхгүй. */
  maintenance: { id: string; title: string; work_from: Date; until: Date }[] | null;
}

/** OpenAPI `getServiceStatus` (ADR-0028): нэвтрэлтгүй. Хэдэн ч хүн дуудсан дотоод шалгалт 10 секундэд нэг л удаа явна. */
@Public()
@Controller('v1/service-status')
export class ServiceStatusController {
  #last: { at: number; view: Promise<ServiceStatusView> } | undefined;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
    @Inject(VALKEY) private readonly valkey: Redis,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  get(): Promise<ServiceStatusView> {
    const now = Date.now();
    if (!this.#last || now - this.#last.at >= CACHE_MS) this.#last = { at: now, view: this.#check() };
    return this.#last.view;
  }

  async #check(): Promise<ServiceStatusView> {
    const e = this.env;
    const metrics = (url: string | undefined) => (url ? () => getText(`${url}/metrics`) : null);
    const [services, maintenance] = await Promise.all([
      serviceStatus({
        database: () => this.db.ping(),
        clickhouse: () => this.ch.query('SELECT 1 AS n FORMAT JSONEachRow', {}, z.object({ n: z.number() }), AbortSignal.timeout(2_000)),
        valkey: () => this.valkey.ping(),
        centrifugo: () =>
          getText(`${e.CENTRIFUGO_API_URL}/api/info`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-API-Key': e.CENTRIFUGO_API_KEY },
            body: '{}',
          }),
        kafka: e.STATUS_KAFKA_BROKERS ? anyBroker(e.STATUS_KAFKA_BROKERS) : null,
        gateway: metrics(e.STATUS_GATEWAY_URL),
        stream: metrics(e.STATUS_STREAM_URL),
        alerts: metrics(e.STATUS_ALERTS_URL),
        notify: e.STATUS_NOTIFY_URL ? healthyMetrics(e.STATUS_NOTIFY_URL) : null,
        reports: e.STATUS_REPORTS_URL ? healthyMetrics(e.STATUS_REPORTS_URL) : null,
      }),
      this.db
        .withTenant(NO_TENANT, (tx) => tx.query<NonNullable<ServiceStatusView['maintenance']>[number]>(MAINTENANCE_SQL, []))
        .catch(() => null),
    ]);
    return { checked_at: new Date(), services, maintenance };
  }
}
