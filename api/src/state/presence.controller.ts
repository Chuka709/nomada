// M01 «Энд хэн байсан бэ»: сонгосон цэгийн орчимд, сонгосон хугацаанд байсан машинууд, ирсэн ба сүүлд байсан цагтай.
// POST: байршил URL, хандалтын логт үлдэхгүй (`lookupAddresses`-тай адил). Tenant нь token-оос, машинууд нь ACL-аас.
import { BadRequestException, Body, Controller, ForbiddenException, Header, HttpCode, Inject, Logger, Post, UnprocessableEntityException } from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { DatabaseService } from '../db/database.service';
import { historyError } from '../history/history-error';
import { unitList, unitParams } from '../history/network';
import { ClickHouseStates } from './clickhouse-states';
import { toUnitState } from './unit-state';

const MAX_WINDOW_MS = 31 * 86_400_000;
const MAX_UNITS = 5000;
/** ClickHouse-ийн 3 секундэд найдвартай багтах хэмжээ (5 сая цэг ≈ 0.4–1 с). */
const MAX_POINTS = 10_000_000;
export const MAX_VISITS = 500;
/** Хүрээний зах дээр GPS хэлбэлзэхэд нэг зогсолт олон болж хуваагдахгүй. */
const MERGE_MS = 5 * 60_000;
const STATE_CHUNK = 1000;

const Input = z.strictObject({
  lat: z.number().min(-85).max(85),
  lon: z.number().min(-180).max(180),
  radius_m: z.number().int().min(25).max(5000),
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
});

const UNITS_SQL = `SELECT v.unit_id::text AS id FROM app.visible_unit_ids($1) v ORDER BY v.unit_id LIMIT $2`;

const COUNT_SQL = `SELECT count() AS n FROM positions
   WHERE tenant_id = {tenant:UUID} AND unit_id IN ${unitList('units')}
     AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64}) FORMAT JSONEachRow`;

// Хүрээнээс 1.5 км-ийн дотор орших цэгүүдийг л уншина. Дараалсан хоёр цэгийн хооронд (≤ 2 минут) хүрээг огтолсон бол «өнгөрсөн».
// Гарсан нь тодорхой цэггүй бол зогсолт үргэлжилнэ: унтаа төхөөрөмж цагаар чимээгүй байдаг.
const VISITS_SQL = `WITH box AS (
    SELECT unit_id AS u, toUnixTimestamp64Milli(device_time) AS t, (latitude - {lat:Float64}) * 110540 AS y,
           (longitude - {lon:Float64}) * 111320 * cos(radians({lat:Float64})) AS x
      FROM positions
     WHERE tenant_id = {tenant:UUID} AND unit_id IN ${unitList('units')}
       AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
       AND has_position AND quality = 'OK' AND abs(y) <= {r:Float64} + 1500 AND abs(x) <= {r:Float64} + 1500
  ), pairs AS (
    SELECT *, lagInFrame(t, 1, 0) OVER w AS pt, lagInFrame(x, 1, 0) OVER w AS px, lagInFrame(y, 1, 0) OVER w AS py
      FROM box WINDOW w AS (PARTITION BY u ORDER BY t ROWS BETWEEN 1 PRECEDING AND CURRENT ROW)
  ), marks AS (
    SELECT u, t, pt, sqrt(x * x + y * y) AS d, d <= {r:Float64} AS here,
           pt > 0 AND sqrt(px * px + py * py) <= {r:Float64} AS was,
           pow(x - px, 2) + pow(y - py, 2) AS l2,
           if(l2 = 0, 0, least(1, greatest(0, -(px * (x - px) + py * (y - py)) / l2))) AS k,
           sqrt(pow(px + k * (x - px), 2) + pow(py + k * (y - py), 2)) AS sd,
           NOT here AND NOT was AND pt > 0 AND t - pt <= 120000 AND sd <= {r:Float64} AS pass,
           here AND (NOT was OR (t - pt > 1800000 AND l2 > 40000)) AS enter,
           if(pass, pt + toInt64(k * (t - pt)), t) AS at
      FROM pairs
  ), runs AS (
    SELECT *, sum(enter OR pass) OVER (PARTITION BY u ORDER BY t ROWS UNBOUNDED PRECEDING) AS n FROM marks WHERE here OR pass
  )
  SELECT toString(u) AS id, min(at) AS a, max(at) AS b, round(min(if(pass, sd, d))) AS closest, max(pass) AS passing, min(pt) = 0 AS opening
    FROM runs GROUP BY u, n ORDER BY a, id LIMIT {limit:UInt32} FORMAT JSONEachRow`;

const num = z.coerce.number();
const flag = z.union([z.boolean(), z.number().transform((v) => v !== 0)]);
const Row = z.object({ id: z.string(), a: num, b: num, closest: num, passing: flag, opening: flag });
type Row = z.infer<typeof Row>;
const CountRow = z.object({ n: num });

export interface Presence {
  unit_id: string;
  /** null: хугацаа эхлэхэд аль хэдийн тэнд байсан. */
  arrived_at: string | null;
  /** Тэнд байсан сүүлийн бичлэг. Чимээгүй зогссон машинд `from`-оос өмнө байж болно. */
  last_seen_at: string;
  /** Зогсоогүй, хоёр цэгийн хооронд хүрээг огтолсон; цаг нь тооцоолсон. */
  passing: boolean;
  closest_m: number;
}

/** Ойрхон завсартайг нэгтгэнэ; `rows` нь `a`-гаар өсөхөөр. */
export function mergeVisits(rows: readonly Row[]): Row[] {
  const last = new Map<string, Row>();
  const out: Row[] = [];
  for (const r of rows) {
    const prev = last.get(r.id);
    if (prev && r.a - prev.b <= MERGE_MS) {
      prev.b = Math.max(prev.b, r.b);
      prev.closest = Math.min(prev.closest, r.closest);
      prev.passing &&= r.passing;
      prev.opening ||= r.opening;
      continue;
    }
    const own = { ...r };
    last.set(r.id, own);
    out.push(own);
  }
  return out;
}

function metres(lat: number, lon: number, p: { lat: number; lon: number }): number {
  const y = (p.lat - lat) * 110_540;
  const x = (p.lon - lon) * 111_320 * Math.cos((lat * Math.PI) / 180);
  return Math.hypot(x, y);
}

const tooLarge = (): UnprocessableEntityException =>
  new UnprocessableEntityException({ code: 'history_too_large', message: 'Энэ хугацаанд хэт олон цэг байна. Хугацааг богиносгоно уу' });

@Controller('v1/presence')
export class PresenceController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
    @Inject(ClickHouseStates) private readonly states: ClickHouseStates,
  ) {}

  private readonly log = new Logger(PresenceController.name);

  /** OpenAPI `findPresence`. */
  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async find(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<{ data: Presence[]; truncated: boolean }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const parsed = Input.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const { lat, lon, radius_m: r } = parsed.data;
    const [from, to] = [Date.parse(parsed.data.from), Date.parse(parsed.data.to)];
    if (!(from < to) || to - from > MAX_WINDOW_MS) throw new BadRequestException('from < to, цонх ≤ 31 хоног');

    const units = (
      await this.db.withTenant(p.tenantId, (tx) => tx.query<{ id: string }>(UNITS_SQL, [p.userId, MAX_UNITS + 1]))
    ).map((u) => u.id);
    if (units.length > MAX_UNITS) throw tooLarge();
    if (units.length === 0) return { data: [], truncated: false };
    try {
      const params = {
        tenant: p.tenantId, ...unitParams('units', units), lat: String(lat), lon: String(lon), r: String(r),
        from: String(from), to: String(to), limit: String(MAX_VISITS + 1),
      };
      const [total] = await this.ch.query(COUNT_SQL, params, CountRow);
      if ((total?.n ?? 0) > MAX_POINTS) throw tooLarge();
      const [rows, before] = await Promise.all([this.ch.query(VISITS_SQL, params, Row), this.#before(p.tenantId, units, from, { lat, lon, r })]);
      const visits = mergeVisits(rows).map((v): Presence => {
        const there = v.opening ? before.get(v.id) : undefined;
        if (there) before.delete(v.id);
        return {
          unit_id: v.id,
          arrived_at: there ? null : new Date(v.a).toISOString(),
          last_seen_at: new Date(v.b).toISOString(),
          passing: v.passing && !there,
          closest_m: Math.min(v.closest, there?.closest_m ?? Infinity),
        };
      });
      const data = [...before.values(), ...visits];
      return { data: data.slice(0, MAX_VISITS), truncated: rows.length > MAX_VISITS || data.length > MAX_VISITS };
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) throw historyError(err, this.log);
      throw err;
    }
  }

  /** Хугацаа эхлэхэд аль хэдийн тэнд байсан машинууд: хугацааны турш нэг ч бичлэг илгээгээгүй нь ч олдоно. */
  async #before(tenant: string, units: readonly string[], from: number, c: { lat: number; lon: number; r: number }): Promise<Map<string, Presence>> {
    const found = new Map<string, Presence>();
    for (let i = 0; i < units.length; i += STATE_CHUNK) {
      const ids = units.slice(i, i + STATE_CHUNK);
      const raw = await this.states.getManyAt(tenant, ids, from);
      ids.forEach((id, k) => {
        const s = raw[k] && toUnitState(id, raw[k], from);
        if (!s?.position || s.device_time === null) return;
        const away = Math.round(metres(c.lat, c.lon, s.position));
        if (away <= c.r) found.set(id, { unit_id: id, arrived_at: null, last_seen_at: s.device_time, passing: false, closest_m: away });
      });
    }
    return found;
  }
}
