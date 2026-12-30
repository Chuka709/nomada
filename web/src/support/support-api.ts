// Nomada-гийн дэмжлэгт хандах хүсэлт (M09, `/v1/support`).
import { t as tr } from '@/i18n/t';
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import type { Draft } from './Thread';
import { CATEGORIES, type Category, TICKET_STATUSES } from './ticket-text';

const Ticket = z.object({
  id: z.string(),
  number: z.number(),
  subject: z.string(),
  category: z.enum(CATEGORIES),
  urgent: z.boolean(),
  status: z.enum(TICKET_STATUSES),
  mine: z.boolean(),
  unread: z.boolean(),
  author: z.string(),
  created_at: z.string(),
  last_at: z.string(),
});
export type Ticket = z.infer<typeof Ticket>;
const Detail = Ticket.extend({
  messages: z.array(
    z.object({ id: z.string(), staff: z.boolean(), author: z.string(), body: z.string(), created_at: z.string() }),
  ),
});
export type TicketDetail = z.infer<typeof Detail>;
const Page = z.object({ data: z.array(Ticket), next_cursor: z.string().nullable() });
export type TicketPage = z.infer<typeof Page>;

const one = (id: string): string => `support/tickets/${encodeURIComponent(id)}`;

export const listTickets = async (after: string | null, fetchFn: typeof fetch = fetch): Promise<TicketPage> =>
  parse(Page, await call(`support/tickets${after ? `?after=${encodeURIComponent(after)}` : ''}`, {}, fetchFn));
export const getTicket = async (id: string, fetchFn: typeof fetch = fetch): Promise<TicketDetail> =>
  parse(Detail, await call(one(id), {}, fetchFn));
export const openTicket = async (
  t: Draft & { subject: string; category: Category; urgent: boolean },
  fetchFn: typeof fetch = fetch,
): Promise<TicketDetail> => parse(Detail, await call('support/tickets', json('POST', t), fetchFn));
export const postMessage = async (id: string, d: Draft, fetchFn: typeof fetch = fetch): Promise<TicketDetail> =>
  parse(Detail, await call(`${one(id)}/messages`, json('POST', d), fetchFn));
export const closeTicket = async (id: string, fetchFn: typeof fetch = fetch): Promise<TicketDetail> =>
  parse(Detail, await call(`${one(id)}/close`, json('POST', {}), fetchFn));
export const countUnreadTickets = async (fetchFn: typeof fetch = fetch): Promise<number> =>
  parse(z.object({ count: z.number() }), await call('support/unread', {}, fetchFn)).count;

/** Уншсан: дээд цэсний тоо шууд шинэчлэгдэнэ. */
export const READ_EVENT = 'nomada:support-read';
export async function markRead(id: string, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`${one(id)}/read`, json('POST', {}), fetchFn);
  window.dispatchEvent(new Event(READ_EVENT));
}

export const STATUS_LABEL = {
  open: tr('Хариу хүлээж байна'),
  answered: tr('Хариу ирсэн'),
  closed: tr('Дууссан#хүсэлт'),
} as const;
