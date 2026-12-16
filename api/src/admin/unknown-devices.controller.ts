import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Param,
  Post,
  Query,
  ServiceUnavailableException,
} from '@nestjs/common';
import { z } from 'zod';
import { ClickHouseClient, ClickHouseUnavailableError } from '../clickhouse/clickhouse-client';
import { PlatformDbService } from '../db/platform-db.service';
import { DEVICE_RE, PROTOCOLS } from '../devices/devices.controller';
import { MODEL_ID } from '../devices/models';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const AssignBody = z.strictObject({
  tenant_id: z.string().regex(UUID),
  unit_id: z.string().regex(UUID),
  // model_id өгвөл протоколыг загвараас авна (өгсөн бол таарах ёстой).
  protocol: z.enum(PROTOCOLS).optional(),
  model_id: z.string().max(64).regex(MODEL_ID).optional(),
  // Аудитад: яагаад, хэний хүсэлтээр (тасалбарын дугаар г.м.).
  reason: z.string().trim().min(3).max(1000),
});

export interface AssignResponse {
  device_id: string;
}

/** platform.assign_device-ийн алдааг HTTP болгоно. Сангийн текстийг 400-д л (оролтын тайлбар) буцаана. */
function assignError(err: unknown): unknown {
  const e = err as { code?: unknown; message?: unknown };
  switch (e.code) {
    case '23505':
      // Аль tenant, аль машинд гэдгийг задруулахгүй.
      return new ConflictException('танигч өөр машинд идэвхтэй, эсвэл машинд идэвхтэй төхөөрөмж бий');
    case 'P0002':
      return new NotFoundException('машин олдсонгүй');
    case '42501':
      return new ForbiddenException();
    case '22023':
      return new BadRequestException(typeof e.message === 'string' ? e.message.replace(/^assign_device: /, '') : '');
    default:
      return err;
  }
}

@Controller('admin/v1/unknown-devices')
export class UnknownDevicesController {
  constructor(
    @Inject(UnknownDevicesService) private readonly svc: UnknownDevicesService,
    @Inject(PlatformDbService) private readonly db: PlatformDbService,
  ) {}

  @Get()
  @RequireStaff('unknown_devices.view')
  @Header('Cache-Control', 'no-store')
  async list(@Query() query: unknown): Promise<UnknownDevicesResponse> {
    const parsed = QuerySchema.safeParse(query);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    return this.svc.list(parsed.data);
  }

  @Post(':identifier/assign')
  @HttpCode(201)
  @RequireStaff('unknown_devices.assign')
  async assign(
    @CurrentStaff() staff: StaffPrincipal,
    @Param('identifier') identifier: string,
    @Body() body: unknown,
  ): Promise<AssignResponse> {
    if (!DEVICE_RE.identifier.test(identifier)) throw new BadRequestException('identifier');
    const parsed = AssignBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const b = parsed.data;
    try {
      const [row] = await this.db.query<{ device_id: string }>(
        'SELECT platform.assign_device($1, $2, $3, $4, $5, $6, $7)::text AS device_id',
        [staff.staffId, b.tenant_id, b.unit_id, identifier, b.protocol ?? '', b.model_id ?? null, b.reason],
      );
      if (!row) throw new Error('assign_device хоосон');
      return { device_id: row.device_id };
    } catch (err) {
      throw assignError(err);
    }
  }
}
