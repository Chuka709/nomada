import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Inject,
  Injectable,
  Logger,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { PlatformDbService } from '../db/platform-db.service';
import { DEVICE_RE } from '../devices/devices.controller';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';
import { ADMIN_CLICKHOUSE } from './admin-clickhouse';

// Decode болоогүй пакет (DLQ, docs/12; ADR-0016 4/4). Эх сурвалж ClickHouse `undecoded_packets` (30 хоног).
//   * summary — шалтгаан/протокол/decoder-ийн хувилбараар нэгтгэсэн тоо (байтгүй, аудитгүй).
//   * packets — НЭГ төхөөрөмжийн түүхий байт (hex). Байтад байршил байж болно → буцаахаас өмнө аудит
//     (`platform.record_dlq_read`); аудит бүтэлгүйтвэл юу ч буцаахгүй.
// `stream.dlq` (stream алгассан мессеж) нь Kafka-д л байдаг — `stream dlq-replay`-ээр (docs/12).

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';
const REASON = /^[a-z_]{1,32}$/;
const PROTOCOL = /^[a-z0-9_]{1,32}$/;

const SummaryQuery = z.object({
  since_days: z.coerce.number().int().min(1).max(30).default(7),
});

const PacketsQuery = z.object({
  identifier: z.string().regex(DEVICE_RE.identifier),
  since_days: z.coerce.number().int().min(1).max(30).default(7),
  reason: z.string().regex(REASON).optional(),
  protocol: z.string().regex(PROTOCOL).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** Нэгтгэлийн бүлгийн дээд тоо (шалтгаан × протокол × хувилбар — бодитоор хэдэн арав). */
export const SUMMARY_MAX = 500;

const SummaryRow = z.object({
  reason: z.string(),
  protocol: z.string(),
  decoder_version: z.string(),
  packets: z.coerce.number(),
  resolved_packets: z.coerce.number(),
  devices: z.coerce.number(),
  last_ms: z.coerce.number(),
});

// Дотор нь пакетаар: нөхсөн пакет (ADR-0044) merge хүртэл resolved_at-гүй эх мөртэйгөө зэрэг харагдана.
const SUMMARY_SQL = `SELECT reason, protocol, decoder_version,
       toUInt64(count()) AS packets,
       toUInt64(countIf(isNotNull(resolved))) AS resolved_packets,
       toUInt64(uniqExact(device)) AS devices,
       toUnixTimestamp64Milli(max(received)) AS last_ms
  FROM (SELECT reason, protocol, decoder_version, packet_id,
               any(device_identifier) AS device, max(received_at) AS received, max(resolved_at) AS resolved
          FROM undecoded_packets
         WHERE received_at >= now64(3) - toIntervalDay({days:UInt16})
         GROUP BY reason, protocol, decoder_version, packet_id)
 GROUP BY reason, protocol, decoder_version
 ORDER BY packets DESC, reason, protocol, decoder_version
 LIMIT {max:UInt32}
FORMAT JSONEachRow`;

const PacketRow = z.object({
  packet_id: z.string(),
  received_ms: z.coerce.number(),
  reason: z.string(),
  detail: z.string(),
  protocol: z.string(),
  transport: z.string(),
  decoder_version: z.string(),
  payload_hex: z.string(),
  resolved_ms: z.coerce.number().nullable(),
  tenant_id: z.string(),
  unit_id: z.string(),
  remote_address: z.string(),
});

// FINAL: ReplacingMergeTree-ийн давхардлыг (дахин оролдлого) хасна; нэг танигч → ORDER BY-ийн угтвар, хямд.
const PACKETS_SQL = `SELECT toString(packet_id) AS packet_id,
       toUnixTimestamp64Milli(received_at) AS received_ms,
       reason, detail, protocol, transport, decoder_version, payload_hex,
       toUnixTimestamp64Milli(resolved_at) AS resolved_ms,
       toString(tenant_id) AS tenant_id, toString(unit_id) AS unit_id, remote_address
  FROM undecoded_packets FINAL
 WHERE device_identifier = {identifier:String}
   AND received_at >= now64(3) - toIntervalDay({days:UInt16})
   AND ({reason:String} = '' OR reason = {reason:String})
   AND ({protocol:String} = '' OR protocol = {protocol:String})
 ORDER BY received_at DESC, packet_id
 LIMIT {limit:UInt32}
FORMAT JSONEachRow`;

export interface UndecodedSummaryItem {
  reason: string;
  protocol: string;
  decoder_version: string;
  packets: number;
  /** Decoder зассаны дараа бүрэн задалж нөхсөн нь (ADR-0044). */
  resolved: number;
  devices: number;
  last_seen: string;
}

export interface UndecodedSummaryResponse {
  items: UndecodedSummaryItem[];
  truncated: boolean;
}

export interface UndecodedPacket {
  packet_id: string;
  received_at: string;
  reason: string;
  detail: string;
  protocol: string;
  transport: string;
  decoder_version: string;
  payload_hex: string;
  /** Дахин задалж нөхсөн цаг; null — задраагүй хэвээр. */
  resolved_at: string | null;
  /** Танигдаагүй төхөөрөмжид null. */
  tenant_id: string | null;
  unit_id: string | null;
  remote_address: string;
}

export interface UndecodedPacketsResponse {
  items: UndecodedPacket[];
}

@Injectable()
export class UndecodedService {
  readonly #logger = new Logger('Undecoded');

  constructor(
    @Inject(ADMIN_CLICKHOUSE) private readonly ch: ClickHouseClient,
    @Inject(PlatformDbService) private readonly db: PlatformDbService,
  ) {}

  async summary(q: z.infer<typeof SummaryQuery>): Promise<UndecodedSummaryResponse> {
    const rows = await this.#ch(() =>
      this.ch.query(SUMMARY_SQL, { days: String(q.since_days), max: String(SUMMARY_MAX) }, SummaryRow),
    );
    return {
      items: rows.map((r) => ({
        reason: r.reason,
        protocol: r.protocol,
        decoder_version: r.decoder_version,
        packets: r.packets,
        resolved: r.resolved_packets,
        devices: r.devices,
        last_seen: new Date(r.last_ms).toISOString(),
      })),
      truncated: rows.length === SUMMARY_MAX,
    };
  }

  async packets(staff: StaffPrincipal, q: z.infer<typeof PacketsQuery>): Promise<UndecodedPacketsResponse> {
    const rows = await this.#ch(() =>
      this.ch.query(
        PACKETS_SQL,
        {
          identifier: q.identifier,
          days: String(q.since_days),
          reason: q.reason ?? '',
          protocol: q.protocol ?? '',
          limit: String(q.limit),
        },
        PacketRow,
      ),
    );
    const items = rows.map((r) => ({
      packet_id: r.packet_id,
      received_at: new Date(r.received_ms).toISOString(),
      reason: r.reason,
      detail: r.detail,
      protocol: r.protocol,
      transport: r.transport,
      decoder_version: r.decoder_version,
      payload_hex: r.payload_hex,
      resolved_at: r.resolved_ms === null ? null : new Date(r.resolved_ms).toISOString(),
      tenant_id: r.tenant_id === ZERO_UUID ? null : r.tenant_id,
      unit_id: r.unit_id === ZERO_UUID ? null : r.unit_id,
      remote_address: r.remote_address,
    }));
    if (items.length === 0) return { items };
    const tenants = [...new Set(items.flatMap((i) => (i.tenant_id === null ? [] : [i.tenant_id])))];
    const filter = { since_days: q.since_days, reason: q.reason ?? null, protocol: q.protocol ?? null, rows: items.length };
    try {
      await this.db.query('SELECT platform.record_dlq_read($1, $2, $3::jsonb, $4::uuid[])', [
        staff.staffId,
        q.identifier,
        JSON.stringify(filter),
        tenants,
      ]);
    } catch (err) {
      if ((err as { code?: unknown }).code === '42501') throw new ForbiddenException();
      throw err;
    }
    return { items };
  }

  async #ch<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) {
        this.#logger.warn(`ClickHouse: ${err.cause instanceof Error ? err.cause.message : 'unknown'}`);
        throw new ServiceUnavailableException();
      }
      throw err;
    }
  }
}

function parse<T extends z.ZodType>(schema: T, query: unknown): z.infer<T> {
  const parsed = schema.safeParse(query);
  if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
  return parsed.data;
}

@Controller('admin/v1/undecoded')
export class UndecodedController {
  constructor(@Inject(UndecodedService) private readonly svc: UndecodedService) {}

  @Get('summary')
  @RequireStaff('dlq.view')
  @Header('Cache-Control', 'no-store')
  summary(@Query() query: unknown): Promise<UndecodedSummaryResponse> {
    return this.svc.summary(parse(SummaryQuery, query));
  }

  @Get('packets')
  @RequireStaff('dlq.view')
  @Header('Cache-Control', 'no-store')
  packets(@CurrentStaff() staff: StaffPrincipal, @Query() query: unknown): Promise<UndecodedPacketsResponse> {
    return this.svc.packets(staff, parse(PacketsQuery, query));
  }
}
