import { describe, expect, it, vi } from 'vitest';
import { archiveUnit, canDelete, deleteUnit, listArchived, restoreUnit } from '@/units/archive-api';

const reply = (status: number, body?: unknown) =>
  vi.fn<typeof fetch>(() =>
    Promise.resolve(new Response(body === undefined ? null : JSON.stringify(body), { status })),
  );

describe('машины архив', () => {
  it('24 цагийн дотор л устгана', () => {
    const now = Date.parse('2026-12-23T12:00:00Z');
    expect(canDelete('2026-12-22T12:00:01Z', now)).toBe(true);
    expect(canDelete('2026-12-22T12:00:00Z', now)).toBe(false);
    expect(canDelete(undefined, now)).toBe(false);
  });
  it('замууд, хайлт, хуудаслалт', async () => {
    const f = reply(200, { data: [], next_cursor: null });
    await listArchived(' а&б ', 'c1', f);
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/archived-units?limit=50&q=%D0%B0%26%D0%B1&after=c1');
    const r = reply(200, { device_restored: false });
    expect(await restoreUnit('u1', r)).toBe(false);
    expect([r.mock.calls[0]?.[0], r.mock.calls[0]?.[1]?.method]).toEqual(['/api/v1/units/u1/restore', 'POST']);
    const d = reply(204);
    await deleteUnit('u1', d);
    expect(d.mock.calls[0]?.[1]?.method).toBe('DELETE');
  });
  it('API-ийн тайлбарыг харуулна', async () => {
    await expect(archiveUnit('u1', reply(409, { detail: 'Хязгаар' }))).rejects.toThrow('Хязгаар');
  });
});
