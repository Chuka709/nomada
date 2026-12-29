import {
  BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, Query,
} from '@nestjs/common';
import { z } from 'zod';
import { PlatformDbService } from '../db/platform-db.service';
import { supportBody, type TicketView } from '../support/support.controller';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';

// Харилцагчийн дэмжлэгийн хүсэлт (M09): platform.*support_ticket* функцээр, хариу, хаалт бүр аудиттай.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COLUMNS = `id::text, number::int AS number, tenant_id::text, tenant_name, tenant_status, user_name, user_email, subject, category, urgent,
  status, waiting_since, created_at, last_at`;
const LIST_SQL = `SELECT ${COLUMNS} FROM platform.support_tickets($1, $2, $3::uuid, 200)`;
const ONE_SQL = `SELECT ${COLUMNS}, messages FROM platform.support_ticket($1, $2)`;

const ListQuery = z.object({
  status: z.enum(['open', 'answered', 'closed']).optional(),
  tenant_id: z.string().regex(UUID, 'tenant_id: UUID биш').optional(),
});
const MessageBody = z.strictObject({
  id: z.guid({ error: 'id: UUID биш' }).transform((v) => v.toLowerCase()),
  body: supportBody,
  /** Зөвхөн ажилтнуудад харагдах тэмдэглэл. */
  internal: z.boolean(),
});

export interface AdminTicket extends Pick<TicketView, 'id' | 'number' | 'subject' | 'category' | 'urgent' | 'status' | 'created_at' | 'last_at'> {
  tenant_id: string;
  tenant_name: string;
  tenant_status: string;
  user_name: string;
  user_email: string | null;
  /** Манай хариуг хүлээж эхэлсэн цаг. */
  waiting_since: Date | null;
}
export interface AdminTicketDetail extends AdminTicket {
  messages: { id: string; staff: boolean; author: string; internal: boolean; body: string; at: string }[];
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function dbError(err: unknown): unknown {
  switch ((err as { code?: unknown }).code) {
    case '42501':
      return new ForbiddenException();
    case 'P0002':
      return new NotFoundException('хүсэлт олдсонгүй');
    case '23505':
      return new ConflictException('id: өөр мессежид ашигласан');
    default:
      return err;
  }
}

@Controller('admin/v1/support-tickets')
export class SupportTicketsController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

  /** `open` нь хүлээсэн хугацаагаар (яаралтай нь түрүүнд), бусад нь сүүлд хөдөлснөөр, 200 хүртэл. */
  @Get()
  @RequireStaff('support_tickets.manage')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentStaff() staff: StaffPrincipal, @Query() query: unknown): Promise<{ items: AdminTicket[] }> {
    const q = parse(ListQuery, query);
    return {
      items: await this.#query<AdminTicket>(LIST_SQL, [
        staff.staffId, q.status ?? null, q.tenant_id ?? null,
      ]),
    };
  }

  @Get(':id')
  @RequireStaff('support_tickets.manage')
  @Header('Cache-Control', 'no-store')
  async get(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string): Promise<AdminTicketDetail> {
    return this.#one(staff, id);
  }

  @Post(':id/messages')
  @HttpCode(200)
  @RequireStaff('support_tickets.manage')
  async post(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<AdminTicketDetail> {
    const b = parse(MessageBody, body);
    if (!UUID.test(id)) throw new NotFoundException('хүсэлт олдсонгүй');
    const [r] = await this.#query<{ result: string }>('SELECT platform.reply_support_ticket($1, $2, $3, $4, $5) AS result', [
      staff.staffId, id, b.id, b.body, b.internal,
    ]);
    if (r?.result === 'conflict') throw new ConflictException('id: өөр мессежид ашигласан');
    return this.#one(staff, id);
  }

  @Post(':id/close')
  @HttpCode(200)
  @RequireStaff('support_tickets.manage')
  async close(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string): Promise<AdminTicketDetail> {
    if (!UUID.test(id)) throw new NotFoundException('хүсэлт олдсонгүй');
    await this.#query('SELECT platform.close_support_ticket($1, $2)', [staff.staffId, id]);
    return this.#one(staff, id);
  }

  async #one(staff: StaffPrincipal, id: string): Promise<AdminTicketDetail> {
    const [t] = UUID.test(id)
      ? await this.#query<AdminTicketDetail>(ONE_SQL, [staff.staffId, id])
      : [];
    if (!t) throw new NotFoundException('хүсэлт олдсонгүй');
    return t;
  }

  async #query<T extends object>(sql: string, values: unknown[]): Promise<T[]> {
    try {
      return await this.db.query<T>(sql, values);
    } catch (err) {
      throw dbError(err);
    }
  }
}
