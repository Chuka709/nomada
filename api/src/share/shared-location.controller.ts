import { Body, Controller, GoneException, Header, HttpCode, HttpException, HttpStatus, Inject, Post, Res, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/principal';
import { RateLimiter } from '../auth/rate-limiter';
import { DatabaseService } from '../db/database.service';
import { parseInvite } from '../driver-app/invite';
import { parse } from '../drivers/shared';
import { etaRange, etaStale } from '../routes/route-plan';
import { StateStore, StateUnavailableError } from '../state/state-store';
import { toUnitState } from '../state/unit-state';
import { WORKS } from './share-sql';

// OpenAPI `openSharedLocation` (M07, ADR-0054): нэвтрэлтгүй зочин. Эрх нь холбоосын 256 битийн token; биед ирнэ, URL-д хэзээ ч үгүй.
// Машины нэр, дугаар, жолооч, хурдыг энд нэмэхгүй (§2).

const TokenBody = z.strictObject({ token: z.string('token: текст байх ёстой').max(200, 'token: 200 тэмдэгтээс урт') });

const OPEN_SQL = `SELECT l.id::text AS id, l.title, l.expires_at, t.name AS organization, l.order_id IS NOT NULL AS is_order,
         l.opened_at IS NULL OR l.opened_at < now() - interval '5 minutes' AS touch,
         coalesce(l.unit_id, r.unit_id)::text AS unit_id, o.status, r.started_at, r.finished_at, r.eta_at, r.eta_error,
         r.unit_id IS NOT NULL AND r.unit_id IN (SELECT v.unit_id FROM app.visible_unit_ids(l.created_by) v) AS route_visible,
         ST_Y(o.dropoff_location) AS lat, ST_X(o.dropoff_location) AS lon, s.arrived_at, s.eta_arrive_at
    FROM share_links l
    JOIN tenants t ON t.id = l.tenant_id AND t.status = 'active'
    LEFT JOIN orders o ON o.tenant_id = l.tenant_id AND o.id = l.order_id
    LEFT JOIN routes r ON r.tenant_id = o.tenant_id AND r.id = o.route_id
    LEFT JOIN route_stop_orders i ON i.tenant_id = r.tenant_id AND i.route_id = r.id AND i.order_id = o.id AND i.action = 'dropoff'
    LEFT JOIN route_stops s ON s.tenant_id = i.tenant_id AND s.id = i.stop_id
   WHERE l.tenant_id = $1 AND l.token_hash = $2 AND l.revoked_at IS NULL AND l.expires_at > now() AND ${WORKS}
     AND EXISTS (SELECT 1 FROM tenant_modules m WHERE m.tenant_id = l.tenant_id AND m.module = 'delivery'
                    AND (m.ends_on IS NULL OR m.ends_on > (now() AT TIME ZONE t.timezone)::date))`;
const TOUCH_SQL = 'UPDATE share_links SET opened_at = now() WHERE tenant_id = $1 AND id = $2::uuid';

interface Row {
  id: string;
  title: string;
  expires_at: Date;
  organization: string;
  is_order: boolean;
  touch: boolean;
  unit_id: string | null;
  status: string | null;
  started_at: Date | null;
  finished_at: Date | null;
  eta_at: Date | null;
  eta_error: string | null;
  route_visible: boolean;
  lat: number | null;
  lon: number | null;
  arrived_at: Date | null;
  eta_arrive_at: Date | null;
}
export type Phase = 'live' | 'waiting' | 'on_way' | 'arrived' | 'delivered' | 'failed' | 'cancelled';
export interface SharedLocation {
  organization: string;
  title: string;
  expires_at: string;
  phase: Phase;
  /** `null`: одоогоор байршил алга, эсвэл энэ үе шатанд харуулахгүй. */
  position: { lat: number; lon: number; course_deg: number | null; at: string } | null;
  moving: boolean;
  destination: { lat: number; lon: number } | null;
  eta: { at: string; range: { from: string; to: string } | null } | null;
}

const gone = (): GoneException => new GoneException('Холбоос хүчингүй болсон. Илгээсэн байгууллагаас шинийг аваарай');

export function phaseOf(r: Pick<Row, 'is_order' | 'status' | 'started_at' | 'finished_at' | 'arrived_at'>): Phase {
  if (!r.is_order) return 'live';
  if (r.status === 'delivered' || r.status === 'failed' || r.status === 'cancelled') return r.status;
  const running = r.started_at !== null && r.finished_at === null;
  if (r.status !== 'in_progress' && !running) return 'waiting';
  return r.arrived_at ? 'arrived' : 'on_way';
}

@Public()
@Controller('v1/shared-location')
export class SharedLocationController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(StateStore) private readonly store: StateStore,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async open(@Body() body: unknown, @Res({ passthrough: true }) res: { header(name: string, value: string): unknown }): Promise<SharedLocation> {
    const invite = parseInvite(parse(TokenBody, body).token, 'shr');
    if (!invite) throw gone();
    const { tenantId, hash } = invite;
    // Тусдаа тоолуур: түгээмэл болсон холбоос байгууллагын API түлхүүрийн хязгаарыг идэхгүй.
    const rate = await this.limiter.hit(`share:${hash.toString('hex')}`, 'link');
    if (!rate.allowed) {
      res.header('Retry-After', String(rate.resetS));
      throw new HttpException('Хэт олон хүсэлт', HttpStatus.TOO_MANY_REQUESTS);
    }
    const [r] = await this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.query<Row>(OPEN_SQL, [tenantId, hash]);
      if (rows[0]?.touch) await tx.query(TOUCH_SQL, [tenantId, rows[0].id]);
      return rows;
    });
    if (!r) throw gone();

    const phase = phaseOf(r);
    const moving = phase === 'on_way' || phase === 'arrived';
    // Маршрут дууссан бол захиалга нь хаагдаагүй үлдсэн ч машиныг цааш дагуулахгүй.
    const shown = phase === 'live' || (moving && r.route_visible && r.finished_at === null);
    const state = shown && r.unit_id ? await this.#state(tenantId, r.unit_id) : null;
    return {
      organization: r.organization,
      title: r.title,
      expires_at: r.expires_at.toISOString(),
      phase,
      position:
        state?.position && state.device_time
          ? { lat: state.position.lat, lon: state.position.lon, course_deg: state.position.course_deg, at: state.device_time }
          : null,
      moving: state?.moving ?? false,
      destination: (phase === 'waiting' || moving) && r.lat !== null && r.lon !== null ? { lat: r.lat, lon: r.lon } : null,
      eta:
        phase === 'on_way' && shown && r.eta_at && r.eta_arrive_at && !etaStale(r.eta_at, r.eta_error, Date.now())
          ? { at: r.eta_arrive_at.toISOString(), range: etaRange(r.eta_arrive_at, r.eta_at) }
          : null,
    };
  }

  async #state(tenantId: string, unitId: string): Promise<ReturnType<typeof toUnitState>> {
    try {
      const [raw] = await this.store.getMany(tenantId, [unitId]);
      return toUnitState(unitId, raw ?? { pos: null, seenMs: null }, Date.now());
    } catch (err) {
      if (err instanceof StateUnavailableError) throw new ServiceUnavailableException();
      throw err;
    }
  }
}
