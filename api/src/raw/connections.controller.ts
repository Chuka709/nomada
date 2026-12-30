// M08 «Холболтын түүх» (ADR-0046): төхөөрөмж хэзээ холбогдож, хэзээ, яагаад салсан — ClickHouse `device_connections`,
// 30 хоног. Эрх, 404-ийн дүрэм нь түүхий мессежтэй (raw-packets) ижил.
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
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { DatabaseService } from '../db/database.service';
import { historyError } from '../history/history-error';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_WINDOW_MS = 31 * 24 * 3600 * 1000;
/**
 * Gateway нээлттэй холболтыг 10 минутаас хойших эхний мессежээр шинэчилдэг, 10 минут чимээгүй бол хаадаг. Түүнээс
 * удаан шинэчлэгдээгүй бол хаагдсан мэдээ нь ирээгүй (gateway гэнэт унасан).
 */
const STALE_MS = 25 * 60_000;

const ListQuery = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

const encodeCursor = (ms: number, id: string): string => Buffer.from(`${String(ms)}|${id}`, 'utf8').toString('base64url');
function decodeCursor(cursor: string): { ms: number; id: string } {
  const [ms, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const n = Number(ms);
  if (!Number.isSafeInteger(n) || n < 0 || id === undefined || !UUID.test(id)) {
    throw new BadRequestException('after: буруу cursor');
  }
  return { ms: n, id };
}

const VISIBLE_SQL = `SELECT 1 FROM app.visible_unit_ids($1) v WHERE v.unit_id = $2::uuid`;

// Нээлттэй байх зуур хэдэн мөртэй: merge-ээс үл хамааран sequence ихийг авна. Цонхноос өмнө холбогдож, цонхонд
// үргэлжилсэн нь ч орно (HAVING).
const PAGE_SQL = `SELECT
    toString(connection_id) AS id,
    toUnixTimestamp64Milli(connected_at) AS connected_ms,
    toUnixTimestamp64Milli(max(last_seen_at)) AS seen_ms,
    toUnixTimestamp64Milli(max(disconnected_at)) AS disconnected_ms,
    argMax(close_reason, sequence) AS reason,
    max(messages) AS message_count,
    max(records) AS record_count,
    any(device_identifier) AS device,
    any(protocol) AS proto,
    any(remote_address) AS address,
    any(gateway_instance) AS gateway
  FROM device_connections
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
   AND connected_at < fromUnixTimestamp64Milli({to:Int64})
   AND (connected_at, connection_id) < (fromUnixTimestamp64Milli({after_ms:Int64}), toUUID({after_id:String}))
 GROUP BY connected_at, connection_id
HAVING greatest(max(last_seen_at), ifNull(max(disconnected_at), max(last_seen_at))) >= fromUnixTimestamp64Milli({from:Int64})
 ORDER BY connected_at DESC, connection_id DESC
 LIMIT {limit:UInt32}
 FORMAT JSONEachRow`;

const num = z.coerce.number();
const Row = z.object({
  id: z.string(),
  connected_ms: num,
  seen_ms: num,
  disconnected_ms: num.nullable(),
  reason: z.string(),
  message_count: num,
  record_count: num,
  device: z.string(),
  proto: z.string(),
  address: z.string(),
  gateway: z.string(),
});

export interface DeviceConnectionView {
  connection_id: string;
  state: 'open' | 'closed' | 'lost';
  connected_at: string;
  disconnected_at: string | null;
  last_message_at: string;
  close_reason: string | null;
  messages: number;
  records: number;
  device_identifier: string;
  protocol: string;
  remote_address: string | null;
  gateway_instance: string | null;
}

const iso = (ms: number): string => new Date(ms).toISOString();

@Controller('v1/units/:unit_id/connections')
export class ConnectionsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
  ) {}

  private readonly log = new Logger(ConnectionsController.name);

  /** OpenAPI `listUnitConnections`: шинээс хуучин руу. */
  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
  ): Promise<{ unit_id: string; data: DeviceConnectionView[]; next_cursor: string | null }> {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
    const unitId = unitParam.toLowerCase();
    if (!UUID.test(unitId)) throw new BadRequestException('unit_id: UUID биш');
    const parsed = ListQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const { limit } = parsed.data;
    const from = Date.parse(parsed.data.from);
    const to = Date.parse(parsed.data.to);
    if (!(from < to) || to - from > MAX_WINDOW_MS) throw new BadRequestException('from < to, цонх ≤ 31 хоног');
    const after = parsed.data.after === undefined ? null : decodeCursor(parsed.data.after);

    const visible = await this.db.withTenant(p.tenantId, (tx) => tx.query(VISIBLE_SQL, [p.userId, unitId]));
    if (visible.length === 0) throw new NotFoundException();

    const params = {
      tenant: p.tenantId,
      unit: unitId,
      from: String(from),
      to: String(to),
      after_ms: String(after?.ms ?? to),
      after_id: after?.id ?? 'ffffffff-ffff-ffff-ffff-ffffffffffff',
      limit: String(limit + 1),
    };
    const rows = await this.ch.query(PAGE_SQL, params, Row).catch((err: unknown) => {
      throw err instanceof ClickHouseUnavailableError ? historyError(err, this.log) : err;
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const staleBefore = Date.now() - STALE_MS;
    return {
      unit_id: unitId,
      data: page.map((r) => ({
        connection_id: r.id,
        state: r.disconnected_ms !== null ? 'closed' : r.seen_ms < staleBefore ? 'lost' : 'open',
        connected_at: iso(r.connected_ms),
        disconnected_at: r.disconnected_ms === null ? null : iso(r.disconnected_ms),
        last_message_at: iso(r.seen_ms),
        close_reason: r.reason || null,
        messages: r.message_count,
        records: r.record_count,
        device_identifier: r.device,
        protocol: r.proto,
        remote_address: r.address || null,
        gateway_instance: r.gateway || null,
      })),
      next_cursor: rows.length > limit && last !== undefined ? encodeCursor(last.connected_ms, last.id) : null,
    };
  }
}
