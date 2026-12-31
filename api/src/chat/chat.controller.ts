import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Headers,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  Res,
  type StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { NeedsModule } from '../access/modules';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { parse, pathId, requireDriver, UNIT_MATCHES } from '../drivers/shared';
import { ChatData, type ChatFile, chatFile, messageId, type MessagePage, messageText, type MessageView, orderId, PageQuery, ReadBody } from './chat-data';

// OpenAPI `listChats` … (M07, ADR-0022 §6): диспетчерийн тал. Эрх `chat.use`, харагдах жолооч — app.visible_driver_ids.
// Диспетчерүүд нэг тал: хэн нэг нь уншвал бүгдэд уншсан.

// Аппын эрх нээлттэй, ажиллаж буй жолооч л мессеж хүлээж авна.
const REACHABLE = `(d.status = 'active' AND EXISTS (
    SELECT 1 FROM users u WHERE u.tenant_id = d.tenant_id AND u.id = d.user_id AND u.status = 'active'))`;
const DRIVER = `d.id::text AS id, d.name, d.phone, d.photo_id::text AS photo_id, d.status, ${REACHABLE} AS reachable,
         (SELECT json_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number)
            FROM driver_assignments a JOIN units u ON u.tenant_id = a.tenant_id AND u.id = a.unit_id AND u.status <> 'deleted'
           WHERE a.tenant_id = d.tenant_id AND a.driver_id = d.id AND a.ended_at IS NULL
             AND u.id IN (SELECT unit_id FROM app.visible_unit_ids($2))) AS unit`;
const LIST_SQL = `SELECT ${DRIVER}, t.last_at, t.last_at::text AS last_ts, m.sender, m.body,
         m.photo_id IS NOT NULL AND m.file_name IS NULL AS photo, ${chatFile('m')} AS file,
         t.driver_read_seq >= t.last_staff_seq AS seen,
         (SELECT count(*)::int FROM chat_messages x WHERE x.tenant_id = t.tenant_id AND x.driver_id = t.driver_id
             AND x.sender = 'driver' AND x.seq > t.staff_read_seq) AS unread
    FROM chat_threads t
    JOIN drivers d ON d.tenant_id = t.tenant_id AND d.id = t.driver_id
    JOIN chat_messages m ON m.tenant_id = t.tenant_id AND m.driver_id = t.driver_id AND m.seq = t.last_seq
   WHERE t.tenant_id = $1 AND t.driver_id IN (SELECT driver_id FROM app.visible_driver_ids($2))
     AND (NOT $3::boolean OR t.last_driver_seq > t.staff_read_seq)
     AND ($4::text IS NULL OR d.name ILIKE $4 OR ${UNIT_MATCHES})
     AND ($5::timestamptz IS NULL OR (t.last_at, t.driver_id) < ($5::timestamptz, $6::uuid))
   ORDER BY t.last_at DESC, t.driver_id DESC LIMIT $7`;
const UNREAD_SQL = `SELECT count(*)::int AS n FROM chat_threads t
   WHERE t.tenant_id = $1 AND t.last_driver_seq > t.staff_read_seq
     AND t.driver_id IN (SELECT driver_id FROM app.visible_driver_ids($2))`;
const DRIVER_SQL = `SELECT ${DRIVER} FROM drivers d WHERE d.tenant_id = $1 AND d.id = $3::uuid`;
const ORDER_SQL = `SELECT 1 FROM orders o WHERE o.tenant_id = $1 AND o.id = $2::uuid
     AND (o.route_id IS NULL OR o.route_id IN (SELECT v.route_id FROM app.visible_route_ids($3::uuid) v))`;

const ListQuery = z.object({
  unread: z.enum(['true', 'false']).default('false'),
  q: z.string().trim().max(200).optional(),
  after: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const Cursor = z.tuple([z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?\+\d\d$/), z.guid()]);
const PostBody = z.strictObject({ id: messageId, body: messageText, order_id: orderId });
const FileQuery = z.strictObject({ order_id: orderId });

interface DriverRow {
  id: string;
  name: string;
  phone: string | null;
  photo_id: string | null;
  status: 'active' | 'archived';
  /** Жолоочийн апп нээлттэй: мессеж хүрнэ. */
  reachable: boolean;
  unit: { id: string; name: string; plate_number: string | null } | null;
}
interface ListRow extends DriverRow {
  last_at: Date;
  last_ts: string;
  sender: 'driver' | 'staff';
  body: string | null;
  photo: boolean;
  file: ChatFile | null;
  seen: boolean;
  unread: number;
}
export interface ChatView {
  driver: DriverRow;
  last: { sender: 'driver' | 'staff'; body: string | null; photo: boolean; file: ChatFile | null; at: string; seen: boolean };
  unread: number;
}
const like = (q: string): string => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
function decode(cursor: string): z.infer<typeof Cursor> {
  try {
    return Cursor.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new BadRequestException('after: буруу cursor');
  }
}

const TZ_SQL = 'SELECT timezone FROM tenants WHERE id = $1';
async function zoneOf(tx: TenantTx, tenant: string): Promise<string> {
  return (await tx.query<{ timezone: string }>(TZ_SQL, [tenant]))[0]?.timezone ?? 'UTC';
}

@NeedsModule('delivery')
@Controller('v1/chats')
export class ChatController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ChatData) private readonly chat: ChatData,
  ) {}

  private static allow(p: Principal): void {
    if (!p.permissions.includes('chat.use')) throw new ForbiddenException();
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: ChatView[]; next_cursor: string | null; timezone: string }> {
    ChatController.allow(p);
    const q = parse(ListQuery, query);
    const after = q.after === undefined ? null : decode(q.after);
    const { rows, timezone } = await this.db.withTenant(p.tenantId, async (tx) => ({
      rows: await tx.query<ListRow>(LIST_SQL, [
        p.tenantId, p.userId, q.unread === 'true', q.q ? like(q.q) : null, after?.[0] ?? null, after?.[1] ?? null, q.limit + 1,
      ]),
      timezone: await zoneOf(tx, p.tenantId),
    }));
    const data = rows.slice(0, q.limit);
    const last = data.at(-1);
    return {
      data: data.map((r) => ({
        driver: { id: r.id, name: r.name, phone: r.phone, photo_id: r.photo_id, status: r.status, reachable: r.reachable, unit: r.unit },
        last: { sender: r.sender, body: r.body, photo: r.photo, file: r.file, at: r.last_at.toISOString(), seen: r.seen },
        unread: r.unread,
      })),
      next_cursor: rows.length > q.limit && last
        ? Buffer.from(JSON.stringify([last.last_ts, last.id]), 'utf8').toString('base64url')
        : null,
      timezone,
    };
  }

  /** Уншаагүй мессежтэй ярианы тоо (цэсний тоо). */
  @Get('unread')
  @Header('Cache-Control', 'no-store')
  async unread(@CurrentPrincipal() p: Principal): Promise<{ count: number }> {
    ChatController.allow(p);
    const [r] = await this.db.withTenant(p.tenantId, (tx) => tx.query<{ n: number }>(UNREAD_SQL, [p.tenantId, p.userId]));
    return { count: r?.n ?? 0 };
  }

  @Get(':driver_id/messages')
  @Header('Cache-Control', 'no-store')
  async messages(
    @CurrentPrincipal() p: Principal,
    @Param('driver_id') raw: string,
    @Query() query: unknown,
  ): Promise<MessagePage & { driver: DriverRow; timezone: string }> {
    ChatController.allow(p);
    const id = pathId(raw);
    const q = parse(PageQuery, query);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const driver = await this.driver(tx, p, id);
      return { driver, timezone: await zoneOf(tx, p.tenantId), ...(await this.chat.page(tx, p.tenantId, id, q)) };
    });
  }

  @Post(':driver_id/messages')
  @HttpCode(200)
  async post(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string, @Body() body: unknown): Promise<MessageView> {
    ChatController.allow(p);
    const id = pathId(raw);
    const b = parse(PostBody, body);
    const m = { id: b.id, body: b.body, order: b.order_id ?? null, writtenAt: new Date().toISOString() };
    return this.chat.post(p, id, 'staff', m, (tx) => this.writable(tx, p, id, m.order));
  }

  @Put(':driver_id/messages/:message_id')
  @HttpCode(200)
  async upload(
    @CurrentPrincipal() p: Principal,
    @Param('driver_id') raw: string,
    @Param('message_id') rawMessage: string,
    @Query() query: unknown,
    @Headers('x-file-name') name: string | undefined,
    @Body() body: unknown,
  ): Promise<MessageView> {
    ChatController.allow(p);
    const id = pathId(raw);
    const m = {
      id: pathId(rawMessage), body: null, order: parse(FileQuery, query).order_id ?? null, writtenAt: new Date().toISOString(),
    };
    return this.chat.postFile(p, id, 'staff', m, body, name, (tx) => this.writable(tx, p, id, m.order));
  }

  @Get(':driver_id/messages/:message_id/photo')
  async photo(
    @CurrentPrincipal() p: Principal,
    @Param('driver_id') raw: string,
    @Param('message_id') rawMessage: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    ChatController.allow(p);
    const id = pathId(raw);
    return this.chat.download(p, id, pathId(rawMessage), 'photo', res, (tx) => requireDriver(tx, p, id));
  }

  @Get(':driver_id/messages/:message_id/file')
  async file(
    @CurrentPrincipal() p: Principal,
    @Param('driver_id') raw: string,
    @Param('message_id') rawMessage: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    ChatController.allow(p);
    const id = pathId(raw);
    return this.chat.download(p, id, pathId(rawMessage), 'file', res, (tx) => requireDriver(tx, p, id));
  }

  @Post(':driver_id/read')
  @HttpCode(204)
  async read(@CurrentPrincipal() p: Principal, @Param('driver_id') raw: string, @Body() body: unknown): Promise<void> {
    ChatController.allow(p);
    const id = pathId(raw);
    await this.chat.read(p, id, 'staff', parse(ReadBody, body).seq, (tx) => requireDriver(tx, p, id));
  }

  private async driver(tx: TenantTx, p: Principal, id: string): Promise<DriverRow> {
    await requireDriver(tx, p, id);
    const [d] = await tx.query<DriverRow>(DRIVER_SQL, [p.tenantId, p.userId, id]);
    if (!d) throw new NotFoundException();
    return d;
  }

  private async writable(tx: TenantTx, p: Principal, id: string, order: string | null): Promise<void> {
    if (!(await this.driver(tx, p, id)).reachable) {
      throw new ConflictException('Жолоочид аппын эрх нээгээгүй тул мессеж хүрэхгүй');
    }
    if (order === null) return;
    if (!p.permissions.includes('orders.manage')) throw new ForbiddenException();
    if ((await tx.query(ORDER_SQL, [p.tenantId, order, p.userId])).length === 0) throw new NotFoundException('Захиалга олдсонгүй');
  }
}
