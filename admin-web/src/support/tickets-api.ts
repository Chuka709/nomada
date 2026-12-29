// Харилцагчийн дэмжлэгийн хүсэлт (`/admin/v1/support-tickets`).
import { z } from 'zod';
import { call } from '@/lib/api';
import type { Draft } from './Thread';
import { CATEGORIES, TICKET_STATUSES, type TicketStatus } from './ticket-text';

const Ticket = z.object({
  id: z.string(),
  number: z.number(),
  tenant_id: z.string(),
  tenant_name: z.string(),
  tenant_status: z.string(),
  user_name: z.string(),
  user_email: z.string().nullable(),
  subject: z.string(),
  category: z.enum(CATEGORIES),
  urgent: z.boolean(),
  status: z.enum(TICKET_STATUSES),
  waiting_since: z.string().nullable(),
  created_at: z.string(),
  last_at: z.string(),
});
export type Ticket = z.infer<typeof Ticket>;
const Detail = Ticket.extend({
  messages: z.array(
    z.object({
      id: z.string(),
      staff: z.boolean(),
      author: z.string(),
      internal: z.boolean(),
      body: z.string(),
      at: z.string(),
    }),
  ),
});
export type TicketDetail = z.infer<typeof Detail>;

export const listTickets = async (status: TicketStatus): Promise<Ticket[]> =>
  (await call(z.object({ items: z.array(Ticket) }), `support-tickets?status=${status}`)).items;
export const getTicket = (id: string): Promise<TicketDetail> => call(Detail, `support-tickets/${id}`);
export const replyTicket = (id: string, d: Draft, internal: boolean): Promise<TicketDetail> =>
  call(Detail, `support-tickets/${id}/messages`, { method: 'POST', body: { ...d, internal } });
export const closeTicket = (id: string): Promise<TicketDetail> =>
  call(Detail, `support-tickets/${id}/close`, { method: 'POST', body: {} });

/** «3 цаг 5 мин», «2 хоног 4 цаг»: хүлээсэн хугацаа. */
export function waited(since: string, now: Date): string {
  const min = Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 60_000));
  const [d, h, m] = [Math.floor(min / 1440), Math.floor((min % 1440) / 60), min % 60];
  if (d > 0) return `${String(d)} хоног${h > 0 ? ` ${String(h)} цаг` : ''}`;
  return h > 0 ? `${String(h)} цаг${m > 0 ? ` ${String(m)} мин` : ''}` : `${String(m)} мин`;
}
