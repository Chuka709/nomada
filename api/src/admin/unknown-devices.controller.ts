import {
  BadRequestException,
  Controller,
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
import { RequireStaff } from './admin-auth.guard';
import { ADMIN_CLICKHOUSE } from './admin-clickhouse';

// Танигдаагүй төхөөрөмж (M08, ADR-0016 §6): холбогдсон боловч бүртгэлгүй танигч. Эх сурвалж нь ClickHouse
// `undecoded_packets` (`reason = 'unknown_device'`, tenant-гүй, 30 хоногийн TTL). Одоо бүртгэлтэйг
// `platform.registered_identifiers()`-ээр хасна (жишээ нь холбогдсоны дараа бүртгүүлсэн).

/** Нэг хүсэлтэд ClickHouse-оос авах танигчийн дээд тоо (сүүлд холбогдсоноор). */
export const UNKNOWN_SCAN_MAX = 1_000;

const QuerySchema = z.object({
  since_days: z.coerce.number().int().min(1).max(30).default(7),
  protocol: z
    .string()
    .regex(/^[a-z0-9_]{1,32}$/)
    .optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const Row = z.object({
  identifier: z.string(),
  last_protocol: z.string(),
  last_address: z.string(),
  first_ms: z.coerce.number(),
  last_ms: z.coerce.number(),
  attempts: z.coerce.number(),
});

// Alias нь баганы нэртэй давхцахгүй (ClickHouse alias-ийг WHERE-д ч орлуулна).
const UNKNOWN_SQL = `SELECT device_identifier AS identifier,
       argMax(protocol, received_at) AS last_protocol,
       argMax(remote_address, received_at) AS last_address,
       toUnixTimestamp64Milli(min(received_at)) AS first_ms,
       toUnixTimestamp64Milli(max(received_at)) AS last_ms,
       toUInt32(uniqExact(packet_id)) AS attempts
  FROM undecoded_packets
 WHERE reason = 'unknown_device'
   AND received_at >= now64(3) - toIntervalDay({days:UInt16})
   AND ({protocol:String} = '' OR protocol = {protocol:String})
 GROUP BY device_identifier
 ORDER BY last_ms DESC, identifier
 LIMIT {scan:UInt32}
FORMAT JSONEachRow`;

export interface UnknownDevice {
  identifier: string;
  protocol: string;
  last_address: string;
  first_seen: string;
  last_seen: string;
  attempts: number;
}

export interface UnknownDevicesResponse {
  items: UnknownDevice[];
  /** true: сүүлд холбогдсон UNKNOWN_SCAN_MAX танигчийг л шалгасан — хуучин нь харагдахгүй байж болно. */
  truncated: boolean;
}

@Injectable()
export class UnknownDevicesService {
  readonly #logger = new Logger('UnknownDevices');

  constructor(
    @Inject(ADMIN_CLICKHOUSE) private readonly ch: ClickHouseClient,
    @Inject(PlatformDbService) private readonly db: PlatformDbService,
  ) {}

  async list(q: z.infer<typeof QuerySchema>): Promise<UnknownDevicesResponse> {
    let rows;
    try {
      rows = await this.ch.query(
        UNKNOWN_SQL,
        { days: String(q.since_days), protocol: q.protocol ?? '', scan: String(UNKNOWN_SCAN_MAX) },
        Row,
      );
    } catch (err) {
      if (err instanceof ClickHouseUnavailableError) {
        this.#logger.warn(`ClickHouse: ${err.cause instanceof Error ? err.cause.message : 'unknown'}`);
        throw new ServiceUnavailableException();
      }
      throw err;
    }
    const registered = new Set(
      rows.length === 0
        ? []
        : (
            await this.db.query<{ identifier: string }>(
              'SELECT r AS identifier FROM platform.registered_identifiers($1::text[]) AS r',
              [rows.map((r) => r.identifier)],
            )
          ).map((r) => r.identifier),
    );
    const items = rows
      .filter((r) => !registered.has(r.identifier))
      .slice(0, q.limit)
      .map((r) => ({
        identifier: r.identifier,
        protocol: r.last_protocol,
        last_address: r.last_address,
        first_seen: new Date(r.first_ms).toISOString(),
        last_seen: new Date(r.last_ms).toISOString(),
        attempts: r.attempts,
      }));
    return { items, truncated: rows.length === UNKNOWN_SCAN_MAX };
  }
}

@Controller('admin/v1/unknown-devices')
export class UnknownDevicesController {
  constructor(@Inject(UnknownDevicesService) private readonly svc: UnknownDevicesService) {}

  @Get()
  @RequireStaff('unknown_devices.view')
  @Header('Cache-Control', 'no-store')
  async list(@Query() query: unknown): Promise<UnknownDevicesResponse> {
    const parsed = QuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    return this.svc.list(parsed.data);
  }
}
