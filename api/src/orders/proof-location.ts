import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Principal } from '../auth/principal';
import { ClickHouseClient } from '../clickhouse/clickhouse-client';
import { DatabaseService } from '../db/database.service';
import { positionAt } from '../history/position-at';
import type { ProofInput, ProofLocation } from './proofs';

// Захиалгыг авч явсан машин, хүргэсэн цаг. Харагдахгүй захиалгад мөр буцаахгүй.
const UNIT_SQL = `SELECT r.unit_id::text AS unit,
         (SELECT e.occurred_at FROM order_events e WHERE e.tenant_id = o.tenant_id AND e.order_id = o.id
             AND e.to_status = 'delivered' ORDER BY e.id DESC LIMIT 1) AS delivered_at
    FROM orders o JOIN routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
   WHERE o.tenant_id = $1 AND o.id = $2::uuid AND r.id IN (SELECT v.route_id FROM app.visible_route_ids($3::uuid) v)`;

/** Баталгааны байршил: илгээсэн төхөөрөмжийнх, эс бөгөөс тухайн үед машин хаана байсан. */
@Injectable()
export class ProofLocator {
  readonly #log = new Logger('ProofLocator');

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
  ) {}

  /** `at` — одоо хүргэж буй цаг; null бол хамгийн сүүлд хүргэсэн цаг. Transaction-ы гадна дуудна. */
  async find(p: Principal, order: string, sent: ProofInput['location'], at: number | null): Promise<ProofLocation | null> {
    if (sent) return { lat: sent.lat, lon: sent.lon, source: 'device', accuracy_m: sent.accuracy_m ?? null };
    const [o] = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ unit: string; delivered_at: Date | null }>(UNIT_SQL, [p.tenantId, order, p.userId]),
    );
    const when = at ?? o?.delivered_at?.getTime() ?? null;
    return o && when !== null ? this.ofUnit(p.tenantId, o.unit, when) : null;
  }

  /** Тухайн мөчид машин хаана байсан. Дуудагч машиныг харах эрхийг шалгасан байна. */
  async ofUnit(tenantId: string, unit: string, at: number): Promise<ProofLocation | null> {
    try {
      const pos = await positionAt(this.ch, tenantId, unit, at);
      return pos && { ...pos, source: 'unit', accuracy_m: null };
    } catch (err) {
      // Байршил нь нэмэлт мэдээлэл: ClickHouse унтарсан үед хүргэлт бүртгэхийг зогсоохгүй.
      this.#log.warn(`баталгааны байршил олдсонгүй: ${String(err)}`);
      return null;
    }
  }
}
