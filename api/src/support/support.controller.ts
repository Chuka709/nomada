import {
  BadRequestException, Body, ConflictException, Controller, Get, Header, HttpCode, HttpException, Inject, NotFoundException, Param, Post, Query,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowInactiveTenant, CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { parse, pathId } from '../drivers/shared';

// OpenAPI `listSupportTickets` … (M09): Nomada-гийн дэмжлэгт хандах. Хүн бүр өөрийн хүсэлтийг, хэрэглэгч удирддаг хүн
// (`users.manage`) байгууллагын бүгдийг харна. Төлбөр хоцорсон, гэрээ зогссон ч нээлттэй. Дотоод тэмдэглэлийг RLS нуудаг.

export const CATEGORIES = ['problem', 'question', 'device', 'billing', 'idea'] as const;

const MINE = `s.tenant_id = $1 AND (s.created_by = $2::uuid OR $3::boolean)`;
const COLUMNS = `s.id::text, s.number::int AS number, s.subject, s.category, s.urgent, s.status, s.created_by = $2::uuid AS mine,
    s.unread AND s.created_by = $2::uuid AS unread, u.display_name AS author, s.created_at, s.last_at`;
const FROM = 'FROM support_tickets s JOIN users u ON u.tenant_id = s.tenant_id AND u.id = s.created_by';
const LIST_SQL = `SELECT ${COLUMNS}, s.last_at::text AS last_ts ${FROM}
   WHERE ${MINE} AND ($4::timestamptz IS NULL OR (s.last_at, s.id) < ($4::timestamptz, $5::uuid))
   ORDER BY s.last_at DESC, s.id DESC LIMIT $6`;
const ONE_SQL = `SELECT ${COLUMNS} ${FROM} WHERE ${MINE} AND s.id = $4::uuid`;
// Хамгийн сүүлийн 500: үүнээс урт ярианд эхнийх нь харагдахгүй.
const MESSAGES_SQL = `SELECT * FROM (
    SELECT m.id::text, m.staff_id IS NOT NULL AS staff, coalesce(m.staff_name, u.display_name) AS author, m.body, m.created_at
      FROM support_messages m LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
     WHERE m.tenant_id = $1 AND m.ticket_id = $2::uuid ORDER BY m.created_at DESC, m.id DESC LIMIT 500) x
   ORDER BY created_at, id`;
const OPEN_SQL = 'SELECT app.open_support_ticket($1::uuid, $2::uuid, $3, $4, $5, $6) AS result';
const POST_SQL = 'SELECT app.post_support_message($1::uuid, $2::uuid, $3::uuid, $4) AS result';
const READ_SQL = 'UPDATE support_tickets SET unread = false WHERE tenant_id = $1 AND id = $2::uuid AND created_by = $3::uuid AND unread';
const CLOSE_SQL = `UPDATE support_tickets SET status = 'closed', waiting_since = NULL
   WHERE tenant_id = $1 AND id = $2::uuid AND status <> 'closed'`;
const UNREAD_SQL = 'SELECT count(*)::int AS n FROM support_tickets WHERE tenant_id = $1 AND created_by = $2::uuid AND unread';

const id = z.guid({ error: 'id: UUID биш' }).transform((v) => v.toLowerCase());
export const supportBody = z
  .string({ error: 'body: бичвэр алга' })
  .trim()
  .min(1, { error: 'Юу болсныг бичнэ үү' })
  .max(5000, { error: '5000 тэмдэгтээс ихгүй бичнэ үү' });
const OpenBody = z.strictObject({
  id,
  subject: z
    .string({ error: 'subject: гарчиг алга' })
    .transform((v) => v.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim())
    .pipe(z.string().min(3, { error: 'Гарчиг 3-аас дээш тэмдэгттэй байна' }).max(150, { error: 'Гарчиг 150 тэмдэгтээс ихгүй байна' })),
  category: z.enum(CATEGORIES, { error: `category: ${CATEGORIES.join(', ')}` }),
  urgent: z.boolean().default(false),
  body: supportBody,
});
const MessageBody = z.strictObject({ id, body: supportBody });
const ListQuery = z.object({
  after: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
const Cursor = z.tuple([z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?[+-]\d\d(:\d\d)?$/), z.guid()]);

export interface TicketView {
  id: string;
  number: number;
  subject: string;
  category: (typeof CATEGORIES)[number];
  urgent: boolean;
  status: 'open' | 'answered' | 'closed';
  mine: boolean;
  /** Өөрийн хүсэлтэд ирсэн, уншаагүй хариутай. */
  unread: boolean;
  author: string;
  created_at: Date;
  last_at: Date;
}
export interface TicketDetail extends TicketView {
  messages: { id: string; staff: boolean; author: string; body: string; created_at: Date }[];
}

const seesAll = (p: Principal): boolean => p.permissions.includes('users.manage');

function decode(cursor: string): z.infer<typeof Cursor> {
  try {
    return Cursor.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
  } catch {
    throw new BadRequestException('after: буруу cursor');
  }
}
function accepted(result: string | undefined, limit: string): void {
  if (result === 'conflict') throw new ConflictException('id: өөр зүйлд ашигласан');
  if (result === 'limit') throw new HttpException(limit, 429);
  if (result === 'missing') throw new NotFoundException();
}
/** Харилцагчид харагдахгүй тэмдэглэлийн, эсвэл өөр байгууллагын id-тай давхцсан. */
function taken(err: unknown): never {
  if ((err as { code?: unknown }).code === '23505') throw new ConflictException('id: өөр зүйлд ашигласан');
  throw err;
}

@AllowInactiveTenant()
@Controller('v1/support')
export class SupportController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get('tickets')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: TicketView[]; next_cursor: string | null }> {
    const q = parse(ListQuery, query);
    const after = q.after === undefined ? null : decode(q.after);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<TicketView & { last_ts: string }>(LIST_SQL, [p.tenantId, p.userId, seesAll(p), after?.[0] ?? null, after?.[1] ?? null, q.limit + 1]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      // eslint-disable-next-line @typescript-eslint/no-unused-vars -- cursor-т л хэрэгтэй
      data: page.map(({ last_ts: _ts, ...t }) => t),
      next_cursor: rows.length > q.limit && last ? Buffer.from(JSON.stringify([last.last_ts, last.id]), 'utf8').toString('base64url') : null,
    };
  }

  /** Уншаагүй хариутай өөрийн хүсэлтийн тоо (цэсний тоо). */
  @Get('unread')
  @Header('Cache-Control', 'no-store')
  async unread(@CurrentPrincipal() p: Principal): Promise<{ count: number }> {
    const [r] = await this.db.withTenant(p.tenantId, (tx) => tx.query<{ n: number }>(UNREAD_SQL, [p.tenantId, p.userId]));
    return { count: r?.n ?? 0 };
  }

  @Post('tickets')
  @HttpCode(200)
  async open(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<TicketDetail> {
    const b = parse(OpenBody, body);
    return this.db
      .withTenant(p.tenantId, async (tx) => {
        const [r] = await tx.query<{ result: string }>(OPEN_SQL, [b.id, p.userId, b.subject, b.category, b.urgent, b.body]);
        accepted(r?.result, 'Өдөрт 10 хүсэлт нээнэ. Өмнөх хүсэлтдээ нэмж бичнэ үү');
        return this.#one(tx, p, b.id);
      })
      .catch(taken);
  }

  @Get('tickets/:ticket_id')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentPrincipal() p: Principal, @Param('ticket_id') raw: string): Promise<TicketDetail> {
    const ticket = pathId(raw);
    return this.db.withTenant(p.tenantId, (tx) => this.#one(tx, p, ticket));
  }

  @Post('tickets/:ticket_id/messages')
  @HttpCode(200)
  async post(@CurrentPrincipal() p: Principal, @Param('ticket_id') raw: string, @Body() body: unknown): Promise<TicketDetail> {
    const ticket = pathId(raw);
    const b = parse(MessageBody, body);
    return this.db
      .withTenant(p.tenantId, async (tx) => {
        await this.#require(tx, p, ticket);
        const [r] = await tx.query<{ result: string }>(POST_SQL, [ticket, b.id, p.userId, b.body]);
        accepted(r?.result, 'Хэт олон мессеж. Түр хүлээгээд дахин бичнэ үү');
        return this.#one(tx, p, ticket);
      })
      .catch(taken);
  }

  @Post('tickets/:ticket_id/read')
  @HttpCode(204)
  async read(@CurrentPrincipal() p: Principal, @Param('ticket_id') raw: string): Promise<void> {
    const ticket = pathId(raw);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await this.#require(tx, p, ticket);
      await tx.query(READ_SQL, [p.tenantId, ticket, p.userId]);
    });
  }

  @Post('tickets/:ticket_id/close')
  @HttpCode(200)
  async close(@CurrentPrincipal() p: Principal, @Param('ticket_id') raw: string): Promise<TicketDetail> {
    const ticket = pathId(raw);
    return this.db.withTenant(p.tenantId, async (tx) => {
      await this.#require(tx, p, ticket);
      await tx.query(CLOSE_SQL, [p.tenantId, ticket]);
      return this.#one(tx, p, ticket);
    });
  }

  async #require(tx: TenantTx, p: Principal, ticket: string): Promise<TicketView> {
    const [t] = await tx.query<TicketView>(ONE_SQL, [p.tenantId, p.userId, seesAll(p), ticket]);
    if (!t) throw new NotFoundException();
    return t;
  }

  async #one(tx: TenantTx, p: Principal, ticket: string): Promise<TicketDetail> {
    const t = await this.#require(tx, p, ticket);
    return { ...t, messages: await tx.query<TicketDetail['messages'][number]>(MESSAGES_SQL, [p.tenantId, ticket]) };
  }
}
