import { describe, expect, it, vi } from 'vitest';
import {
  type Connection,
  lastedMs,
  loadConnections,
  offlineBeforeMs,
  reasonText,
  silentBeforeEnd,
} from '@/connections/connections-api';

const c = (over: Partial<Connection>): Connection => ({
  connection_id: 'a',
  state: 'closed',
  connected_at: '2026-12-30T10:00:00.000Z',
  disconnected_at: '2026-12-30T10:05:00.000Z',
  last_message_at: '2026-12-30T10:04:00.000Z',
  close_reason: 'device_closed',
  messages: 3,
  records: 5,
  protocol: 'teltonika',
  remote_address: null,
  ...over,
});
const NOW = Date.parse('2026-12-30T11:00:00Z');

describe('холболтын түүх', () => {
  it('үргэлжилсэн хугацаа: нээлттэй бол одоо хүртэл, салсан мэдээгүй бол сүүлийн мессеж хүртэл', () => {
    expect(lastedMs(c({}), NOW)).toBe(5 * 60_000);
    expect(lastedMs(c({ state: 'open', disconnected_at: null }), NOW)).toBe(60 * 60_000);
    expect(lastedMs(c({ state: 'lost', disconnected_at: null }), NOW)).toBe(4 * 60_000);
  });

  it('холбоогүй байсан хугацаа: давхцсан холболтод тэг, өмнөх нь мэдэгдэхгүй бол хоосон', () => {
    const later = c({ connected_at: '2026-12-30T10:15:00.000Z' });
    expect(offlineBeforeMs(later, c({}))).toBe(10 * 60_000);
    expect(offlineBeforeMs(c({ connected_at: '2026-12-30T10:03:00.000Z' }), c({}))).toBe(0);
    expect(offlineBeforeMs(later, c({ close_reason: 'idle_timeout' })), 'чимээгүй болсноос').toBe(11 * 60_000);
    expect(offlineBeforeMs(later, c({ state: 'open', disconnected_at: null, close_reason: null }))).toBeNull();
    expect(offlineBeforeMs(later, undefined)).toBeNull();
  });

  it('шалтгаан; шинэ шалтгаан тодорхойгүй гэж гарна', () => {
    expect(reasonText(c({}))).toBe('Төхөөрөмж өөрөө салсан');
    expect(reasonText(c({ close_reason: 'шинэ' }))).toBe('Тодорхойгүй');
    expect(reasonText(c({ state: 'lost', close_reason: null }))).toBe('Салсан мэдээ ирээгүй');
    expect(reasonText(c({ state: 'open', close_reason: null }))).toBeNull();
  });

  it('сүүлийн мессежийн цагийг салахаас нь зөрүүтэй үед л хэлнэ', () => {
    expect(silentBeforeEnd(c({}))).toBe(true);
    expect(silentBeforeEnd(c({ last_message_at: '2026-12-30T10:04:58.000Z' }))).toBe(false);
    expect(silentBeforeEnd(c({ state: 'open', disconnected_at: null }))).toBe(false);
    expect(silentBeforeEnd(c({ state: 'lost', disconnected_at: null }))).toBe(true);
  });

  it('харагдахгүй машин: ойлгомжтой алдаа', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({}, { status: 404 })));
    const range = { from: new Date(0), to: new Date(1) };
    await expect(loadConnections('u1', range, null, f)).rejects.toThrow('Машин олдсонгүй');
  });

  it('хүсэлтийн хаяг, cursor', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.resolve(Response.json({ data: [c({})], next_cursor: null })));
    const range = { from: new Date('2026-12-30T00:00:00Z'), to: new Date('2026-12-31T00:00:00Z') };
    expect((await loadConnections('u1', range, 'x', f)).data).toHaveLength(1);
    expect(f.mock.calls[0]?.[0]).toBe(
      '/api/v1/units/u1/connections?from=2026-12-30T00%3A00%3A00.000Z&to=2026-12-31T00%3A00%3A00.000Z&limit=200&after=x',
    );
  });
});
