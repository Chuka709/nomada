// M08 «GPRS команд» (ADR-0015): машины идэвхтэй төхөөрөмж рүү команд дараалалд оруулах, түүх, цуцлах.
// Мөр нэмэх/цуцлахад сангийн trigger outbox-д `device.commands` бичнэ (20261218000100) → relay → Kafka → gateway.
// P1-д зөвхөн унших командууд, текст нь загварын сангаас (`device_models.commands`) — чөлөөт текст хүлээж авахгүй.
// `commands.send` эрх; машин нь ACL-ээр (app.visible_unit_ids) — харах эрхгүй, өөр tenant-ийн машин 404.
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  HttpException,
  HttpStatus,
  Inject,
  NotFoundException,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** P1: төхөөрөмжийн төлөвийг өөрчлөхгүй командууд (загварын сангийн түлхүүр). */
export const READ_COMMANDS = ['location', 'info', 'version'] as const;
/** Машин бүрт минутад. docs/05 «unit бүрийн командын rate limit». */
export const RATE_PER_MINUTE = 6;
/** Илгээсэн командын хариуг хүлээх хугацаа (ADR-0015): энэ хооронд шинэ команд хүлээж авахгүй. */
const RESPONSE_WINDOW = '5 minutes';

const CreateBody = z.strictObject({
  command: z.enum(READ_COMMANDS),
  // Төхөөрөмж холбогдохыг хүлээх хугацаа: 1 минут – 7 хоног, анхдагч 24 цаг.
  ttl_seconds: z.number().int().min(60).max(604_800).default(86_400),
});
const ListQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(50) });

export type CommandStatus = 'queued' | 'sent' | 'responded' | 'failed' | 'expired' | 'cancelled';

export interface CommandView {
  id: string;
  unit_id: string;
  device_id: string;
  device_identifier: string;
  command: string;
  text: string;
  status: CommandStatus;
  created_by: string;
  created_at: string;
  expires_at: string;
  sent_at: string | null;
  responded_at: string | null;
  response: string | null;
  error: string | null;
}

interface Row extends Omit<CommandView, 'created_at' | 'expires_at' | 'sent_at' | 'responded_at'> {
  created_at: Date;
  expires_at: Date;
  sent_at: Date | null;
  responded_at: Date | null;
}
const view = (r: Row): CommandView => ({
  ...r,
  created_at: r.created_at.toISOString(),
  expires_at: r.expires_at.toISOString(),
  sent_at: r.sent_at?.toISOString() ?? null,
  responded_at: r.responded_at?.toISOString() ?? null,
});

// SQL-ийг бүтнээр нь тогтмол болгож бичнэ (lint: string залгахгүй). Хугацаа нь дууссан queued-ийг expired гэж харуулна
// (gateway ч илгээхгүй); мөрийг дараагийн командын үед шинэчилнэ.
const LIST_SQL = `SELECT id::text, unit_id::text, device_id::text, device_identifier, command, text,
    CASE WHEN status = 'queued' AND expires_at <= now() THEN 'expired' ELSE status END AS status,
    created_by::text, created_at, expires_at, sent_at, responded_at, response, error
  FROM device_commands WHERE tenant_id = $1 AND unit_id = $2::uuid
  ORDER BY created_at DESC, id LIMIT $3`;
const INSERT_SQL = `INSERT INTO device_commands (tenant_id, unit_id, device_id, device_identifier, protocol, command,
    type, text, created_by, expires_at)
  VALUES ($1, $2::uuid, $3::uuid, $4, $5, $6, 'custom', $7, $8::uuid, now() + make_interval(secs => $9))
  RETURNING id::text, unit_id::text, device_id::text, device_identifier, command, text, status, created_by::text,
    created_at, expires_at, sent_at, responded_at, response, error`;
const CANCEL_SQL = `UPDATE device_commands SET status = 'cancelled', updated_at = now()
  WHERE tenant_id = $1 AND unit_id = $2::uuid AND id = $3::uuid AND status = 'queued' AND expires_at > now()
  RETURNING id`;

function uuidOf(param: string, name: string): string {
  const id = param.toLowerCase();
  if (!UUID.test(id)) throw new BadRequestException(`${name}: UUID биш`);
  return id;
}

interface ActiveDevice {
  id: string;
  device_identifier: string;
  protocol: string;
  model_id: string | null;
  commands: Record<string, unknown> | null;
}

@NeedsModule('commands')
@Controller('v1/units/:unit_id/commands')
export class CommandsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('commands.send')) throw new ForbiddenException();
  }

  private static async assertVisible(tx: TenantTx, p: Principal, unitId: string): Promise<void> {
    const rows = await tx.query(`SELECT 1 FROM app.visible_unit_ids($1) v WHERE v.unit_id = $2::uuid`, [
      p.userId,
      unitId,
    ]);
    if (rows.length === 0) throw new NotFoundException();
  }

  /** OpenAPI `listUnitCommands`: шинээс хуучин руу. */
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Query() query: unknown,
  ): Promise<{ data: CommandView[] }> {
    CommandsController.allow(p);
    const unitId = uuidOf(unitParam, 'unit_id');
    const q = ListQuery.safeParse(query);
    if (!q.success) throw new BadRequestException('limit');
    const rows = await this.db.withTenant(p.tenantId, async (tx) => {
      await CommandsController.assertVisible(tx, p, unitId);
      return tx.query<Row>(LIST_SQL, [p.tenantId, unitId, q.data.limit]);
    });
    return { data: rows.map(view) };
  }

  /**
   * OpenAPI `sendUnitCommand`. Машины идэвхтэй төхөөрөмжийн мөрийг түгжиж (зэрэг хоёр хүсэлт), өмнөх команд
   * хүлээгдэж/хариу хүлээж байвал 409, минутын хязгаар давбал 429.
   */
  @Post()
  @HttpCode(201)
  async send(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Body() body: unknown,
  ): Promise<CommandView> {
    CommandsController.allow(p);
    const unitId = uuidOf(unitParam, 'unit_id');
    const parsed = CreateBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.issues.map((i) => i.path.join('.')).join(', '));
    const b = parsed.data;
    return this.db.withTenant(p.tenantId, async (tx) => {
      await CommandsController.assertVisible(tx, p, unitId);
      // Идэвхгүй машины төхөөрөмжийг gateway хүлээж авахгүй (INACTIVE_DEVICE) — команд хүргэгдэхгүй.
      const [u] = await tx.query<{ status: string }>(`SELECT status FROM units WHERE tenant_id = $1 AND id = $2::uuid`, [
        p.tenantId,
        unitId,
      ]);
      if (u?.status !== 'active') throw new ConflictException('машин идэвхгүй — команд хүргэгдэхгүй');
      const [device] = await tx.query<ActiveDevice>(
        `SELECT d.id::text, d.device_identifier, d.protocol, d.model_id, m.commands
           FROM devices d LEFT JOIN app.device_models m ON m.id = d.model_id
          WHERE d.tenant_id = $1 AND d.unit_id = $2::uuid AND d.removed_at IS NULL
            FOR UPDATE OF d`,
        [p.tenantId, unitId],
      );
      if (!device) throw new ConflictException('машинд идэвхтэй төхөөрөмж алга');
      if (device.model_id === null) {
        throw new BadRequestException('төхөөрөмжийн загвар тодорхойгүй — model_id-г тохируулна уу');
      }
      const text = device.commands?.[b.command];
      if (typeof text !== 'string' || text.length === 0) {
        throw new BadRequestException(`${device.model_id} загвар «${b.command}» командыг дэмжихгүй`);
      }

      const [recent] = await tx.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM device_commands
          WHERE tenant_id = $1 AND unit_id = $2::uuid AND created_at > now() - interval '1 minute'`,
        [p.tenantId, unitId],
      );
      if ((recent?.n ?? 0) >= RATE_PER_MINUTE) {
        throw new HttpException('командын хязгаар: минутад 6', HttpStatus.TOO_MANY_REQUESTS);
      }

      await tx.query(
        `UPDATE device_commands SET status = 'expired', updated_at = now()
          WHERE tenant_id = $1 AND device_id = $2::uuid AND status = 'queued' AND expires_at <= now()`,
        [p.tenantId, device.id],
      );
      const busy = await tx.query(
        `SELECT 1 FROM device_commands
          WHERE tenant_id = $1 AND device_id = $2::uuid
            AND ((status = 'queued' AND expires_at > now())
                 OR (status = 'sent' AND sent_at > now() - $3::interval))
          LIMIT 1`,
        [p.tenantId, device.id, RESPONSE_WINDOW],
      );
      if (busy.length > 0) throw new ConflictException('өмнөх команд хүлээгдэж байна — дуусах эсвэл цуцлахыг хүлээнэ үү');

      const [row] = await tx.query<Row>(INSERT_SQL, [
        p.tenantId,
        unitId,
        device.id,
        device.device_identifier,
        device.protocol,
        b.command,
        text,
        p.userId,
        b.ttl_seconds,
      ]);
      if (!row) throw new Error('device_commands: INSERT мөр буцаасангүй');
      return view(row);
    });
  }

  /** OpenAPI `cancelUnitCommand`: зөвхөн хүлээгдэж буй (илгээгээгүй) команд. */
  @Delete(':command_id')
  @HttpCode(204)
  async cancel(
    @CurrentPrincipal() p: Principal,
    @Param('unit_id') unitParam: string,
    @Param('command_id') commandParam: string,
  ): Promise<void> {
    CommandsController.allow(p);
    const unitId = uuidOf(unitParam, 'unit_id');
    const commandId = uuidOf(commandParam, 'command_id');
    await this.db.withTenant(p.tenantId, async (tx) => {
      await CommandsController.assertVisible(tx, p, unitId);
      const done = await tx.query(CANCEL_SQL, [p.tenantId, unitId, commandId]);
      if (done.length > 0) return;
      const exists = await tx.query(
        `SELECT 1 FROM device_commands WHERE tenant_id = $1 AND unit_id = $2::uuid AND id = $3::uuid`,
        [p.tenantId, unitId, commandId],
      );
      if (exists.length === 0) throw new NotFoundException();
      throw new ConflictException('зөвхөн хүлээгдэж буй командыг цуцална');
    });
  }
}
