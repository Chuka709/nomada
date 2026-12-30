// M08 «Түүхий мессеж харагч»: нэг машины төхөөрөмжөөс ирсэн пакет (hex) — ClickHouse `raw_packets`, 30 хоног.
// Decode хийгдээгүй бол шалтгаан (`undecoded_packets`). Суулгагч/админы оношилгоо тул `units.configure` эрх.
// Tenant нь token-оос, машин нь ACL-ийн ганц тодорхойлолтоор (app.visible_unit_ids) — харах эрхгүй, өөр
// tenant-ийн, байхгүй машин бүгд 404 (байгаа эсэхийг задруулахгүй).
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
import { historyError } from '../history/history-error';
import { DatabaseService } from '../db/database.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Нэг хүсэлтийн цонх — бусад түүхийн endpoint-той ижил (openapi `To`). */
const MAX_WINDOW_MS = 31 * 24 * 3600 * 1000;

const ListQuery = z.object({
  from: z.iso.datetime({ offset: true }),
  to: z.iso.datetime({ offset: true }),
  after: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(1000).default(100),
});

// Cursor: сүүлийн мөрийн (received_at мс, packet_id) — шинээс хуучин руу keyset.
interface Cursor {
  ms: number;
  id: string;
}
const encodeCursor = (c: Cursor): string => Buffer.from(`${String(c.ms)}|${c.id}`, 'utf8').toString('base64url');
function decodeCursor(cursor: string): Cursor {
  const [ms, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const n = Number(ms);
  if (!Number.isSafeInteger(n) || n < 0 || id === undefined || !UUID.test(id)) {
    throw new BadRequestException('after: буруу cursor');
  }
  return { ms: n, id };
}

const VISIBLE_SQL = `SELECT 1 FROM app.visible_unit_ids($1) v WHERE v.unit_id = $2::uuid`;

// ReplacingMergeTree: sink-ийн дахин оролдлогын давхардал merge-ээс өмнө харагдаж болно — LIMIT 1 BY.
// Алиас нь баганын нэрээс өөр: ClickHouse-д алиас багана сүүдэрлэж, WHERE-ийн UUID харьцуулалтыг эвдэнэ.
const PAGE_SQL = `SELECT
    toString(packet_id) AS id,
    toUnixTimestamp64Milli(received_at) AS received_ms,
    device_identifier, protocol, transport, payload_hex, remote_address, gateway_instance
  FROM raw_packets
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
   AND received_at >= fromUnixTimestamp64Milli({from:Int64}) AND received_at < fromUnixTimestamp64Milli({to:Int64})
   AND (received_at, packet_id) < (fromUnixTimestamp64Milli({after_ms:Int64}), toUUID({after_id:String}))
 ORDER BY received_at DESC, packet_id DESC
 LIMIT 1 BY packet_id
 LIMIT {limit:UInt32}
 FORMAT JSONEachRow`;

// Хуудасны пакетуудын decode хийгдээгүй шалтгаан. Өдрийн partition-оор хязгаарлана.
// Дахин задалж нөхсөн пакет (ADR-0044) задарсанд тооцогдоно.
const REASON_SQL = `SELECT toString(packet_id) AS id, any(reason) AS reason, any(detail) AS detail
  FROM undecoded_packets
 WHERE tenant_id = {tenant:UUID} AND unit_id = {unit:UUID}
   AND received_at >= fromUnixTimestamp64Milli({from:Int64}) AND received_at <= fromUnixTimestamp64Milli({to:Int64})
   AND packet_id IN {ids:Array(UUID)}
 GROUP BY packet_id
HAVING isNull(max(resolved_at))
 FORMAT JSONEachRow`;

const num = z.coerce.number();
const PacketRow = z.object({
  id: z.string(),
  received_ms: num,
  device_identifier: z.string(),
  protocol: z.string(),
  transport: z.string(),
  payload_hex: z.string(),
  remote_address: z.string(),
  gateway_instance: z.string(),
});
const ReasonRow = z.object({ id: z.string(), reason: z.string(), detail: z.string() });

export interface RawPacketView {
  packet_id: string;
  received_at: string;
  device_identifier: string;
  protocol: string;
  transport: string;
  size_bytes: number;
  payload_hex: string;
  remote_address: string | null;
  gateway_instance: string | null;
  undecoded: { reason: string; detail: string | null } | null;
}

@Controller('v1/units/:unit_id/raw-packets')
export class RawPacketsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ClickHouseClient) private readonly ch: ClickHouseClient,
  ) {}

  private readonly log = new Logger(RawPacketsController.name);

  /** OpenAPI `listUnitRawPackets`: шинээс хуучин руу. */
  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
  ): Promise<{ unit_id: string; data: RawPacketView[]; next_cursor: string | null }> {
    if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
    const unitId = unitParam.toLowerCase();
    if (!UUID.test(unitId)) throw new BadRequestException('unit_id: UUID биш');
    const parsed = ListQuery.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const fromMs = Date.parse(parsed.data.from);
    const toMs = Date.parse(parsed.data.to);
    if (!(fromMs < toMs) || toMs - fromMs > MAX_WINDOW_MS) {
      throw new BadRequestException('from < to, цонх ≤ 31 хоног');
    }
    const after = parsed.data.after === undefined ? null : decodeCursor(parsed.data.after);
    const limit = parsed.data.limit;

    const visible = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ '?column?': number }>(VISIBLE_SQL, [p.userId, unitId]),
    );
    if (visible.length === 0) throw new NotFoundException();

    const base = { tenant: p.tenantId, unit: unitId, from: String(fromMs), to: String(toMs) };
    try {
      const rows = await this.ch.query(
        PAGE_SQL,
        {
          ...base,
          // Cursor-гүй: цонхны төгсгөлөөс том утга — эхний хуудас.
          after_ms: String(after?.ms ?? toMs),
          after_id: after?.id ?? 'ffffffff-ffff-ffff-ffff-ffffffffffff',
          limit: String(limit + 1),
        },
        PacketRow,
      );
      const page = rows.slice(0, limit);
      const reasons = new Map<string, { reason: string; detail: string | null }>();
      // Хуудас шинээс хуучин руу: сүүлийнх нь хамгийн хуучин.
      const oldest = page.at(-1);
      const newest = page.at(0);
      if (oldest !== undefined && newest !== undefined) {
        const found = await this.ch.query(
          REASON_SQL,
          {
            tenant: p.tenantId,
            unit: unitId,
            from: String(oldest.received_ms),
            to: String(newest.received_ms),
            ids: `[${page.map((r) => `'${r.id}'`).join(',')}]`,
          },
          ReasonRow,
        );
        for (const r of found) reasons.set(r.id, { reason: r.reason, detail: r.detail || null });
      }
      const last = oldest;
      return {
        unit_id: unitId,
        data: page.map((r) => ({
          packet_id: r.id,
          received_at: new Date(r.received_ms).toISOString(),
          device_identifier: r.device_identifier,
          protocol: r.protocol,
          transport: r.transport,
          size_bytes: r.payload_hex.length / 2,
          payload_hex: r.payload_hex,
          remote_address: r.remote_address || null,
          gateway_instance: r.gateway_instance || null,
          undecoded: reasons.get(r.id) ?? null,
        })),
        next_cursor:
          rows.length > limit && last !== undefined ? encodeCursor({ ms: last.received_ms, id: last.id }) : null,
      };
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) {
        throw historyError(err, this.log);
      }
      throw err;
    }
  }
}
