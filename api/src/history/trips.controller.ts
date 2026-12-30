// M01/M09 «Аялал, зогсолт» (docs/16): ClickHouse-ийн цэгүүдээс тайлангийн дүрмээр тухай бүрд нь тооцно, хадгалахгүй.
// Машиныг ACL-ийн ганц тодорхойлолтоор (app.visible_unit_ids) шүүнэ; эрх — `positions.view`.
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Inject,
  Logger,
  NotFoundException,
  Param,
  Query,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowApiKey } from '../auth/api-key';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { DatabaseService } from '../db/database.service';
import { readPoints } from '../reports/point-reader';
import { ReportRejected } from '../reports/rejected';
import { usable } from '../reports/tables';
import { tripViews, type TripView } from './trips';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_WINDOW_MS = 31 * 24 * 3600 * 1000;
/** Нэг хүсэлтэд зэрэг унших машин. */
const PARALLEL = 4;
/** Нэг хуудсанд үзэх машины дээд тоо: олон машин яваагүй байсан ч хүсэлт богино. */
const SCAN_MAX = 200;
/** Үүнээс удвал бэлэн болсныг нь `next_cursor`-той буцаана. */
const BUDGET_MS = 5_000;

const uuid = z
  .string()
  .transform((v) => v.toLowerCase())
  .pipe(z.string().regex(UUID, { error: 'UUID биш' }));
const TripsQuery = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  kind: z.enum(['trip', 'stop']).optional(),
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});
const FleetQuery = TripsQuery.extend({ group_id: uuid.optional() });
type TripsQuery = z.infer<typeof TripsQuery>;

/** Дараагийн хуудас энэ машины `ms`-ээс хойш эхэлсэн мөрөөс (шинэ машин бол -1). */
interface Cursor {
  unitId: string;
  ms: number;
}
const encodeCursor = (c: Cursor): string => Buffer.from(`${c.unitId}|${String(c.ms)}`, 'utf8').toString('base64url');
function decodeCursor(cursor: string): Cursor {
  const [unitId = '', ms = ''] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!UUID.test(unitId) || !/^(-1|\d{1,15})$/.test(ms)) throw new BadRequestException('after: буруу cursor');
  return { unitId, ms: Number(ms) };
}

interface UnitRow {
  id: string;
  ignition_sensor: string;
  stop_min_minutes: number;
  stop_speed_kmh: number;
}
const ONE_SQL = `SELECT u.id::text AS id, u.ignition_sensor, u.stop_min_minutes, u.stop_speed_kmh
    FROM app.visible_unit_ids($2) v JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id
   WHERE v.unit_id = $3::uuid`;
// Бүлэг ба дэд бүлгүүд. Харах эрхгүй, байхгүй бүлэг → хоосон (`GET /v1/states`-тэй ижил).
const FLEET_SQL = `WITH RECURSIVE g AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = $3::uuid
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1
  )
  SELECT u.id::text AS id, u.ignition_sensor, u.stop_min_minutes, u.stop_speed_kmh
    FROM app.visible_unit_ids($2) v JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id
   WHERE ($3::uuid IS NULL OR EXISTS (
           SELECT 1 FROM unit_group_members m JOIN g ON g.id = m.group_id
            WHERE m.tenant_id = $1 AND m.unit_id = v.unit_id))
     AND ($4::uuid IS NULL OR v.unit_id >= $4::uuid)
   ORDER BY v.unit_id
   LIMIT $5`;

export interface TripPage {
  data: TripView[];
  next_cursor: string | null;
}

@Controller('v1')
export class TripsController {
  readonly #log = new Logger(TripsController.name);
  readonly #points: ReturnType<typeof readPoints>;

  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) ch: ClickHouseClient,
  ) {
    this.#points = readPoints(ch);
  }

  /** OpenAPI `listUnitTrips`. */
  @SupportView()
  @Get('units/:unit_id/trips')
  @AllowApiKey('trips:read')
  @Header('Cache-Control', 'no-store')
  async one(@CurrentPrincipal() p: Principal, @Param('unit_id') unitParam: string, @Query() query: unknown): Promise<TripPage> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const unitId = unitParam.toLowerCase();
    if (!UUID.test(unitId)) throw new BadRequestException('unit_id: UUID биш');
    const { q, from, to, after } = this.#parse(TripsQuery, query);
    if (after !== null && after.unitId !== unitId) throw new BadRequestException('after: өөр машины cursor');
    const units = await this.db.withTenant(p.tenantId, (tx) => tx.query<UnitRow>(ONE_SQL, [p.tenantId, p.userId, unitId]));
    if (units.length === 0) throw new NotFoundException();
    return this.#page(p.tenantId, units, q, from, to, after);
  }

  /** OpenAPI `listTrips`: машинаар нь, дотор нь эхэлсэн цагаар. */
  @SupportView()
  @Get('trips')
  @AllowApiKey('trips:read')
  @Header('Cache-Control', 'no-store')
  async fleet(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<TripPage> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const { q, from, to, after } = this.#parse(FleetQuery, query);
    const units = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<UnitRow>(FLEET_SQL, [p.tenantId, p.userId, q.group_id ?? null, after?.unitId ?? null, SCAN_MAX + 1]),
    );
    return this.#page(p.tenantId, units, q, from, to, after);
  }

  #parse<Q extends TripsQuery>(schema: z.ZodType<Q>, query: unknown): { q: Q; from: number; to: number; after: Cursor | null } {
    const parsed = schema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const q = parsed.data;
    const [from, to] = [Date.parse(q.from), Date.parse(q.to)];
    if (!(from < to) || to - from > MAX_WINDOW_MS) throw new BadRequestException('from < to, цонх ≤ 31 хоног');
    return { q, from, to, after: q.after === undefined ? null : decodeCursor(q.after) };
  }

  /** `units` — id-аар өсөхөөр; SCAN_MAX-аас илүү ирсэн нь дараагийн хуудас байгааг хэлнэ. */
  async #page(tenantId: string, units: readonly UnitRow[], q: TripsQuery, from: number, to: number, after: Cursor | null): Promise<TripPage> {
    const started = Date.now();
    const data: TripView[] = [];
    const end = Math.min(units.length, SCAN_MAX);
    let next = 0;
    while (next < end && data.length < q.limit && (next === 0 || Date.now() - started < BUDGET_MS)) {
      const batch = units.slice(next, Math.min(next + PARALLEL, end));
      for (const list of await this.#read(tenantId, batch, from, to, q.kind)) {
        data.push(...list.filter((t) => after === null || t.unit_id !== after.unitId || Date.parse(t.start_at) > after.ms));
      }
      next += batch.length;
    }
    if (data.length > q.limit) {
      data.length = q.limit;
      const last = data.at(-1);
      return { data, next_cursor: last ? encodeCursor({ unitId: last.unit_id, ms: Date.parse(last.start_at) }) : null };
    }
    const unit = units[next];
    return { data, next_cursor: unit ? encodeCursor({ unitId: unit.id, ms: -1 }) : null };
  }

  async #read(tenantId: string, units: readonly UnitRow[], from: number, to: number, kind: TripsQuery['kind']): Promise<TripView[][]> {
    const ctl = new AbortController();
    try {
      return await Promise.all(
        units.map(async (u) => {
          const raw = await this.#points(tenantId, u.id, from, to, ctl.signal);
          const p = usable({ ignition: u.ignition_sensor !== 'none' }, raw);
          return tripViews(u.id, p, { minMinutes: u.stop_min_minutes, speedKmh: u.stop_speed_kmh }, kind);
        }),
      );
    } catch (err) {
      if (err instanceof ReportRejected) {
        throw new UnprocessableEntityException('Энэ хугацаанд хэт олон цэг байна. Хугацааг богиносгоно уу');
      }
      if (err instanceof ClickHouseUnavailableError) {
        this.#log.warn(`ClickHouse боломжгүй: ${(err.cause as Error | undefined)?.message ?? err.message}`);
        throw new ServiceUnavailableException();
      }
      throw err;
    } finally {
      // Нэг нь алдаа өгвөл үлдсэн уншилтыг зогсооно.
      ctl.abort();
    }
  }
}
