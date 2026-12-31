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
  Res,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowApiKey, reads } from '../auth/api-key';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { DatabaseService } from '../db/database.service';
import { historyError } from '../history/history-error';
import { ClickHouseStates } from './clickhouse-states';
import { LatestSensors, type SensorValues } from './latest-sensors';
import { loadDrivers, MAX_ADDRESS_UNITS, withAddresses, withDriver } from './state-extras';
import { StateStore, StateUnavailableError, type RawState } from './state-store';
import { toUnitState, type UnitState } from './unit-state';

const DAY_MS = 86_400_000;
/** Нэг хүсэлтэд шалгах машины дээд тоо (Valkey-ийн 1000-ын pipeline × 5) — үлдсэнийг next_cursor-оор. */
export const INACTIVE_SCAN_MAX = 5_000;
const INACTIVE_CHUNK = 1_000;

/** Fastify-ийн reply-ийн хэрэгтэй хэсэг (fastify нь шууд хамаарал биш). */
interface ReplyHeaders {
  header(name: string, value: string): unknown;
}

/** `sensors` алга: утга одоогоор мэдэгдэхгүй (Valkey унтарсан, мессеж хараахан ирээгүй). */
type StateView = UnitState & { sensors?: SensorValues };
/** `silent_since`: чимээгүй эхэлсэн цаг (сүүлийн мессеж эсвэл төхөөрөмж суурилуулсан цагийн аль хожуу нь). */
type InactiveState = UnitState & { silent_since: string };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Cursor: сүүлийн unit_id (base64url) — клиентэд тунгалаг биш ч утгагүй; keyset (OFFSET байхгүй).
const encodeCursor = (unitId: string): string => Buffer.from(unitId, 'utf8').toString('base64url');
function decodeCursor(cursor: string): string {
  const id = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!UUID.test(id)) throw new BadRequestException('after: буруу cursor');
  return id;
}

const flag = z.enum(['true', 'false']).transform((v) => v === 'true');
const UnitQuery = z.object({ address: flag.default(false) });
const ListQuery = UnitQuery.extend({
  group_id: z
    .string()
    .transform((v) => v.toLowerCase())
    .pipe(z.string().regex(UUID))
    .optional(),
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

/** Хаяг нь цэг бүрд сангийн ажил: том хуудсанд хэдэн секунд болно. */
function checkAddressPage(q: { address: boolean; limit: number }): void {
  if (q.address && q.limit > MAX_ADDRESS_UNITS) {
    throw new BadRequestException(`limit: address=true үед ${String(MAX_ADDRESS_UNITS)}-аас ихгүй`);
  }
}

const AtQuery = z.object({
  at: z.iso.datetime({ offset: true }),
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});
/** Хөтчийн цаг бага зэрэг түрүүлж явж болно. */
const CLOCK_SKEW_MS = 5 * 60_000;

const InactiveQuery = ListQuery.extend({
  inactive_days: z.coerce.number().int().min(1).max(365).default(3),
});

// ACL-ийн ганц тодорхойлолт (app.visible_unit_ids) + сонгосон бүлэг ба дэд бүлгүүд. Харах эрхгүй бүлэг,
// өөр tenant-ийн бүлэг → хоосон (байгаа эсэхийг задруулахгүй).
const PAGE_SQL = `WITH RECURSIVE g AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = $3::uuid
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1
  )
  SELECT v.unit_id::text AS id, u.ignition_sensor
    FROM app.visible_unit_ids($2) v
    JOIN units u ON u.tenant_id = $1 AND u.id = v.unit_id
   WHERE ($3::uuid IS NULL OR EXISTS (
           SELECT 1 FROM unit_group_members m JOIN g ON g.id = m.group_id
            WHERE m.tenant_id = $1 AND m.unit_id = v.unit_id))
     AND ($4::uuid IS NULL OR v.unit_id > $4::uuid)
   ORDER BY v.unit_id
   LIMIT $5`;

// Идэвхгүй машины нэр дэвшигч: ACL + бүлэг (PAGE_SQL-тэй ижил), статус `active`, идэвхтэй төхөөрөмжтэй. Түр
// зогсоосон машин ба төхөөрөмжгүй машин мессеж ирүүлэхгүй нь хэвийн — тэдгээрийг «эвдэрсэн» гэж харуулахгүй.
// Төхөөрөмж суурилуулсан цаг: дөнгөж суурилуулсан, хараахан холбогдоогүй төхөөрөмжийг шууд идэвхгүй гэхгүй.
const INACTIVE_SQL = `WITH RECURSIVE g AS (
    SELECT id FROM unit_groups WHERE tenant_id = $1 AND id = $3::uuid
    UNION
    SELECT c.id FROM unit_groups c JOIN g ON c.parent_id = g.id WHERE c.tenant_id = $1
  )
  SELECT v.unit_id::text AS id, un.ignition_sensor,
         (extract(epoch FROM d.installed_at) * 1000)::bigint::text AS installed_ms
    FROM app.visible_unit_ids($2) v
    JOIN units un ON un.tenant_id = $1 AND un.id = v.unit_id AND un.status = 'active'
    JOIN LATERAL (SELECT max(d.installed_at) AS installed_at FROM devices d
                   WHERE d.tenant_id = $1 AND d.unit_id = v.unit_id AND d.removed_at IS NULL) d
      ON d.installed_at IS NOT NULL
   WHERE ($3::uuid IS NULL OR EXISTS (
           SELECT 1 FROM unit_group_members m JOIN g ON g.id = m.group_id
            WHERE m.tenant_id = $1 AND m.unit_id = v.unit_id))
     AND ($4::uuid IS NULL OR v.unit_id > $4::uuid)
   ORDER BY v.unit_id
   LIMIT $5`;

/** Асаалтын утас холбогдоогүй машин (`units.ignition_sensor = 'none'`): төхөөрөмжийн `ign` бодит биш — харуулахгүй. */
function withSensor(state: UnitState, unit: { ignition_sensor: string } | undefined): UnitState {
  return unit?.ignition_sensor === 'none' ? { ...state, ignition: null } : state;
}

function withValues(state: UnitState, values: SensorValues | undefined): StateView {
  return values ? { ...state, sensors: values } : state;
}

const UNIT_SQL = `SELECT u.ignition_sensor FROM units u
  WHERE u.tenant_id = $1 AND u.id = $3::uuid AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($2))`;

@Controller('v1')
export class StatesController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(StateStore) private readonly store: StateStore,
    @Inject(ClickHouseStates) private readonly history: ClickHouseStates,
    @Inject(LatestSensors) private readonly sensors: LatestSensors,
  ) {}

  private readonly log = new Logger(StatesController.name);

  /**
   * Valkey → унтарсан бол ClickHouse (docs/12: «Сүүлийн төлөв удаан (ClickHouse-аас)»). Хариуны
   * `X-State-Source` header нь эх сурвалжийг заана. Хоёулаа унтарсан бол 503.
   */
  private async states(tenantId: string, unitIds: readonly string[], res: ReplyHeaders): Promise<RawState[]> {
    try {
      const raw = await this.store.getMany(tenantId, unitIds);
      res.header('X-State-Source', 'valkey');
      return raw;
    } catch (err) {
      if (!(err instanceof StateUnavailableError)) throw err;
    }
    try {
      const raw = await this.history.getMany(tenantId, unitIds);
      res.header('X-State-Source', 'clickhouse');
      return raw;
    } catch (err) {
      if (err instanceof StateUnavailableError) {
        this.log.warn(`Valkey ба ClickHouse хоёулаа боломжгүй: ${(err.cause as Error | undefined)?.message ?? err.message}`);
        throw new ServiceUnavailableException();
      }
      throw err;
    }
  }

  /** OpenAPI `getUnitState`: нэг машины сүүлийн төлөв. Харах эрхгүй, өөр tenant-ийн машин 404. */
  @SupportView()
  @Get('units/:unit_id/state')
  @AllowApiKey('states:read', reads('states', (s: StateView) => s.unit_id))
  @Header('Cache-Control', 'no-store')
  async one(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ReplyHeaders,
  ): Promise<StateView> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const id = unitParam.toLowerCase();
    if (!UUID.test(id)) throw new BadRequestException('unit_id: UUID биш');
    const q = UnitQuery.safeParse(query);
    if (!q.success) throw new BadRequestException('address');
    const { unit, shown, drivers } = await this.db.withTenant(p.tenantId, async (tx) => {
      const [row] = await tx.query<{ ignition_sensor: string }>(UNIT_SQL, [p.tenantId, p.userId, id]);
      if (!row) throw new NotFoundException();
      return { unit: row, shown: await LatestSensors.shown(tx, p.tenantId, [id]), drivers: await loadDrivers(tx, p, [id]) };
    });
    const [[raw], sensors] = await Promise.all([
      this.states(p.tenantId, [id], res),
      this.sensors.forUnit(p.tenantId, id, shown, unit.ignition_sensor !== 'none'),
    ]);
    const state = withDriver(
      withValues(withSensor(toUnitState(id, raw ?? { pos: null, seenMs: null }, Date.now()), unit), sensors),
      drivers,
    );
    return q.data.address ? ((await withAddresses(this.db, p.tenantId, [state]))[0] ?? state) : state;
  }

  /** OpenAPI `listStates`: хэрэглэгчийн харах эрхтэй машинуудын сүүлийн төлөв (газрын зургийн эхний төлөв). */
  @SupportView()
  @Get('states')
  @AllowApiKey('states:read', reads('states', (s: StateView) => s.unit_id))
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ReplyHeaders,
  ): Promise<{ data: StateView[]; next_cursor: string | null }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const parsed = ListQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    checkAddressPage(parsed.data);
    const { group_id: groupId, after, limit } = parsed.data;
    const afterId = after === undefined ? null : decodeCursor(after);

    const { rows, shown, drivers } = await this.db.withTenant(p.tenantId, async (tx) => {
      const found = await tx.query<{ id: string; ignition_sensor: string }>(PAGE_SQL, [
        p.tenantId,
        p.userId,
        groupId ?? null,
        afterId,
        limit + 1,
      ]);
      const ids = found.slice(0, limit).map((r) => r.id);
      return {
        rows: found,
        shown: await LatestSensors.shown(tx, p.tenantId, ids),
        drivers: await loadDrivers(tx, p, ids),
      };
    });
    const units = rows.slice(0, limit);
    const page = units.map((r) => r.id);
    const unwired = new Set(units.filter((u) => u.ignition_sensor === 'none').map((u) => u.id));
    const [raw, values] = await Promise.all([
      this.states(p.tenantId, page, res),
      this.sensors.forUnits(p.tenantId, shown, (id) => !unwired.has(id)),
    ]);
    const configured = new Set(shown.map((s) => s.unit_id));
    const now = Date.now();
    const last = page.at(-1);
    const data = units.map((u, i) =>
      withDriver(
        withValues(
          withSensor(toUnitState(u.id, raw[i] ?? { pos: null, seenMs: null }, now), u),
          values.get(u.id) ?? (configured.has(u.id) ? undefined : {}),
        ),
        drivers,
      ),
    );
    return {
      data: parsed.data.address ? await withAddresses(this.db, p.tenantId, data) : data,
      next_cursor: rows.length > limit && last !== undefined ? encodeCursor(last) : null,
    };
  }

  /** OpenAPI `listStatesAt`: өнгөрсөн нэг агшинд машин бүр хаана, ямар төлөвтэй байсан (түүхээс, `listStates`-тай ижил дүрмээр). */
  @SupportView()
  @Get('states/at')
  @Header('Cache-Control', 'no-store')
  async at(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: UnitState[]; next_cursor: string | null }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const parsed = AtQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const { after, limit } = parsed.data;
    const at = Date.parse(parsed.data.at);
    if (at > Date.now() + CLOCK_SKEW_MS) throw new BadRequestException('at: ирээдүйн цаг');
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ id: string; ignition_sensor: string }>(PAGE_SQL, [
        p.tenantId, p.userId, null, after === undefined ? null : decodeCursor(after), limit + 1,
      ]),
    );
    const units = rows.slice(0, limit);
    let raw: RawState[];
    try {
      raw = await this.history.getManyAt(p.tenantId, units.map((u) => u.id), at);
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) throw historyError(err, this.log);
      throw err;
    }
    const last = units.at(-1);
    return {
      data: units.map((u, i) => withSensor(toUnitState(u.id, raw[i] ?? { pos: null, seenMs: null }, at), u)),
      next_cursor: rows.length > limit && last !== undefined ? encodeCursor(last.id) : null,
    };
  }

  /**
   * OpenAPI `listInactiveStates` (M08 «идэвхгүй unit илрүүлэх»): идэвхтэй статустай, төхөөрөмж суурилуулсан боловч
   * `inactive_days`-аас удаан мессеж ирүүлээгүй (эсвэл огт холбогдоогүй) машинууд. Сервер талд шүүдэг тул нэг хуудас
   * `limit`-ээс цөөн байж болно — `next_cursor` байгаа бол үргэлжлүүлнэ (хүсэлт бүр ≤ INACTIVE_SCAN_MAX машин шалгана).
   */
  @SupportView()
  @Get('states/inactive')
  @AllowApiKey('states:read', reads('states', (s: StateView) => s.unit_id))
  @Header('Cache-Control', 'no-store')
  async inactive(
    @CurrentPrincipal() p: Principal,
    @Query() query: unknown,
    @Res({ passthrough: true }) res: ReplyHeaders,
  ): Promise<{ data: InactiveState[]; next_cursor: string | null }> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const parsed = InactiveQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    checkAddressPage(parsed.data);
    const { group_id: groupId, after, limit, inactive_days: days } = parsed.data;
    let cursor = after === undefined ? null : decodeCursor(after);

    const now = Date.now();
    const cutoff = now - days * DAY_MS;
    const found: InactiveState[] = [];
    let scanned = 0;
    let more = true;
    while (more && found.length < limit && scanned < INACTIVE_SCAN_MAX) {
      const take = Math.min(INACTIVE_CHUNK, INACTIVE_SCAN_MAX - scanned);
      const rows = await this.db.withTenant(p.tenantId, (tx) =>
        tx.query<{ id: string; ignition_sensor: string; installed_ms: string }>(INACTIVE_SQL, [
          p.tenantId,
          p.userId,
          groupId ?? null,
          cursor,
          take + 1,
        ]),
      );
      const page = rows.slice(0, take);
      const ids = page.map((r) => r.id);
      more = rows.length > take;
      const raw = await this.states(p.tenantId, ids, res);
      for (const [i, id] of ids.entries()) {
        scanned += 1;
        cursor = id;
        const state = withSensor(toUnitState(id, raw[i] ?? { pos: null, seenMs: null }, now), page[i]);
        // Чимээгүй эхэлсэн цаг: сүүлийн мессеж эсвэл төхөөрөмж суурилуулсан цагийн аль хожуу нь.
        const last = state.connection.last_message_at;
        const since = Math.max(last === null ? 0 : Date.parse(last), Number(page[i]?.installed_ms ?? 0));
        if (since < cutoff) found.push({ ...state, silent_since: new Date(since).toISOString() });
        if (found.length === limit) {
          more ||= i < ids.length - 1;
          break;
        }
      }
    }
    const drivers = await this.db.withTenant(p.tenantId, (tx) => loadDrivers(tx, p, found.map((s) => s.unit_id)));
    const data = found.map((s) => withDriver(s, drivers));
    return {
      data: parsed.data.address ? await withAddresses(this.db, p.tenantId, data) : data,
      next_cursor: more && cursor !== null ? encodeCursor(cursor) : null,
    };
  }
}
