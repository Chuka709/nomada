// M03/M08 «Сүлжээний хамрах хүрээ» (ADR-0036): машинуудын явсан газрыг зургаан өнцөгт нүдэнд хувааж дохио, сүлжээгүй, нөхөж ирсэн цэгийг тоолно.
// Tenant нь token-оос, машинууд нь ACL-аас (app.visible_unit_ids). Эрх — `positions.view`.
import {
  BadRequestException, Controller, ForbiddenException, Get, Header, Inject, Logger, NotFoundException, Query, UnprocessableEntityException,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { DatabaseService } from '../db/database.service';
import { historyError } from './history-error';
import { BASELINE_SQL, type Generation, generationOf, NETWORK_COLUMNS, networkModels, type Operator, operatorOf, unitList, unitParams } from './network';

const MAX_WINDOW_MS = 31 * 24 * 3600 * 1000;
/** ClickHouse-ийн 3 секундэд багтах хэмжээ (1 сая цэг ≈ 1 с). */
const MAX_POINTS = 3_000_000;
const MAX_CELLS = 5000;
const MAX_UNITS = 5000;

const CoverageQuery = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  unit_id: z.uuid().toLowerCase().optional(),
  detail: z.coerce.number().int().min(4).max(9).default(7),
});

const UNITS_SQL = `SELECT v.unit_id::text AS id FROM app.visible_unit_ids($1) v
   WHERE $2::uuid IS NULL OR v.unit_id = $2::uuid ORDER BY v.unit_id LIMIT $3`;

const SCOPE = `tenant_id = {tenant:UUID} AND unit_id IN ${unitList('units')}
     AND device_time >= fromUnixTimestamp64Milli({from:Int64}) AND device_time < fromUnixTimestamp64Milli({to:Int64})
     AND has_position AND valid`;
const COUNT_SQL = `SELECT count() AS n FROM positions WHERE ${SCOPE} FORMAT JSONEachRow`;

// Нэг уншилтаар гурван нэгтгэл: k = 0 нийт, 1 оператор × үе, 2 нүд. Нүдийг цэг олонтойгоос нь эхэлж хязгаарлана.
// H3 функцууд 0 индексэд алдаа өгдөг тул нүд биш мөрд дурын хүчинтэй индекс (`cell`) тавина.
const COVERAGE_SQL = `WITH base AS (${BASELINE_SQL}),
  points AS (
    SELECT unit_id AS u, geoToH3(latitude, longitude, {detail:UInt8}) AS c, ${NETWORK_COLUMNS}
      FROM positions INNER JOIN base ON bu = unit_id WHERE ${SCOPE}
  ),
  agg AS (
    SELECT multiIf(grouping(c) = 0, 2, grouping(net_op) = 0, 1, 0) AS k, c, net_op, net_gen,
           count() AS n, uniq(u) AS nu, countIf(op0 = 0) AS nn, countIf(op0 > 0) AS no, countIf(net_late) AS nl, countIf(net_sig >= 0) AS ns,
           sumIf(net_sig, net_sig >= 0) AS ss
      FROM (SELECT *, net_op AS op0 FROM points)
     GROUP BY GROUPING SETS ((), (net_op, net_gen), (c))
  )
  SELECT k, if(k = 2, c, 608643056689741823) AS cell, h3ToString(cell) AS h,
         arrayMap(p -> [round(p.2, 5), round(p.1, 5)], h3ToGeoBoundary(cell)) AS ring,
         net_op AS op, net_gen AS gen, n, nu, nn, no, nl, ns, ss
    FROM agg ORDER BY k = 2, n DESC, c LIMIT {limit:UInt32} FORMAT JSONEachRow`;

const num = z.coerce.number();
const CountRow = z.object({ n: num });
const Row = z.object({
  k: num, h: z.string(), ring: z.array(z.tuple([num, num])), op: num, gen: num,
  n: num, nu: num, nn: num, no: num, nl: num, ns: num, ss: num,
});
type Row = z.infer<typeof Row>;

interface Counts {
  points: number;
  no_network: number;
  late: number;
  signal_percent: number | null;
}
export interface Coverage {
  detail: number;
  truncated: boolean;
  /** `reported`: сүлжээтэй, сүлжээгүйгээ хэлсэн цэг. */
  summary: Counts & { units: number; reported: number };
  operators: (Counts & { operator: Operator | null; generation: Generation | null })[];
  cells: (Counts & { id: string; units: number; ring: [lon: number, lat: number][] })[];
}

const counts = (r: Row): Counts => ({
  points: r.n, no_network: r.nn, late: r.nl, signal_percent: r.ns === 0 ? null : Math.round(r.ss / r.ns),
});

@Controller('v1/network/coverage')
export class CoverageController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
  ) {}

  private readonly log = new Logger(CoverageController.name);

  /** OpenAPI `getNetworkCoverage`. */
  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<Coverage> {
    if (!p.permissions.includes('positions.view')) throw new ForbiddenException();
    const parsed = CoverageQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const q = parsed.data;
    const from = Date.parse(q.from);
    const to = Date.parse(q.to);
    if (!(from < to) || to - from > MAX_WINDOW_MS) throw new BadRequestException('from < to, цонх ≤ 31 хоног');

    const scope = await this.db.withTenant(p.tenantId, async (tx) => {
      const rows = await tx.query<{ id: string }>(UNITS_SQL, [p.userId, q.unit_id ?? null, MAX_UNITS + 1]);
      const units = rows.map((r) => r.id);
      return { units, models: await networkModels(tx, units, from, to) };
    });
    if (q.unit_id !== undefined && scope.units.length === 0) throw new NotFoundException();
    if (scope.units.length > MAX_UNITS) throw tooLarge();
    const params = {
      tenant: p.tenantId, ...unitParams('units', scope.units), ...scope.models,
      from: String(from), to: String(to), detail: String(q.detail), limit: String(MAX_CELLS + 1000),
    };
    try {
      const [total] = scope.units.length === 0 ? [] : await this.ch.query(COUNT_SQL, params, CountRow);
      if (total === undefined || total.n === 0) return empty(q.detail);
      if (total.n > MAX_POINTS) throw tooLarge();
      return toCoverage(q.detail, await this.ch.query(COVERAGE_SQL, params, Row));
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) throw historyError(err, this.log);
      throw err;
    }
  }
}

const tooLarge = (): UnprocessableEntityException =>
  new UnprocessableEntityException({ code: 'history_too_large', message: 'Энэ хугацаанд хэт олон цэг байна. Хугацааг богиносгоно уу' });

const empty = (detail: number): Coverage => ({
  detail, truncated: false,
  summary: { points: 0, no_network: 0, late: 0, signal_percent: null, units: 0, reported: 0 },
  operators: [], cells: [],
});

export function toCoverage(detail: number, rows: readonly Row[]): Coverage {
  const total = rows.find((r) => r.k === 0);
  if (total === undefined) return empty(detail);
  const cells = rows.filter((r) => r.k === 2);
  return {
    detail,
    truncated: cells.length > MAX_CELLS,
    summary: { ...counts(total), units: total.nu, reported: total.nn + total.no },
    // Сүлжээгүй цэг ямар операторынх гэдэг нь мэдэгдэхгүй: зөвхөн `summary`-д.
    operators: rows
      .filter((r) => r.k === 1 && r.op !== 0)
      .map((r) => ({ ...counts(r), operator: operatorOf(r.op), generation: generationOf(r.gen) })),
    cells: cells.slice(0, MAX_CELLS).map((r) => ({ ...counts(r), id: r.h, units: r.nu, ring: r.ring })),
  };
}
