import { describe, expect, it, vi } from 'vitest';
import { countUnreadTickets, getTicket, listTickets, openTicket } from '@/support/support-api';

const ticket = {
  id: '11111111-1111-4111-8111-111111111111',
  number: 1001,
  subject: 'Машин алга',
  category: 'problem',
  urgent: false,
  status: 'open',
  mine: true,
  unread: false,
  author: 'Бат',
  created_at: '2026-12-30T00:00:00.000Z',
  last_at: '2026-12-30T00:00:00.000Z',
};
const reply = (body: unknown, status = 200) =>
  vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body, { status })));

describe('support-api', () => {
  it('жагсаалт: cursor кодлогдоно', async () => {
    const f = reply({ data: [ticket], next_cursor: null });
    expect((await listTickets('a+b', f)).data).toHaveLength(1);
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/support/tickets?after=a%2Bb');
    await listTickets(null, f);
    expect(f.mock.calls[1]?.[0]).toBe('/api/v1/support/tickets');
  });
  it('нээх: ID-г дуудагч өгнө', async () => {
    const f = reply({ ...ticket, messages: [] });
    await openTicket({ id: ticket.id, subject: 'Машин алга', category: 'problem', urgent: true, body: 'x' }, f);
    expect(f.mock.calls[0]?.[1]).toMatchObject({ method: 'POST' });
    const sent = f.mock.calls[0]?.[1]?.body;
    expect(typeof sent === 'string' && JSON.parse(sent)).toMatchObject({ id: ticket.id, urgent: true });
  });
  it('серверийн тайлбар хэрэглэгчид хүрнэ, буруу хэлбэр алдаа', async () => {
    const limit = reply({ detail: 'Өдөрт 10 хүсэлт нээнэ' }, 429);
    await expect(getTicket(ticket.id, limit)).rejects.toThrow('Өдөрт 10 хүсэлт нээнэ');
    await expect(countUnreadTickets(reply({ n: 1 }))).rejects.toThrow();
  });
});
