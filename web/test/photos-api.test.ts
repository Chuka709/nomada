import { describe, expect, it, vi } from 'vitest';
import { addPhoto, deletePhoto, fitInside, listPhotos, photoUrl } from '@/places/photos-api';

const photo = { id: 'x1', content_type: 'image/jpeg', size_bytes: 10, created_at: '2026-12-22T00:00:00Z' };
const ok = (body: unknown, status = 200): Response =>
  new Response(status === 204 ? null : JSON.stringify(body), { status });

const P = { kind: 'places', id: 'p1' } as const;

describe('цэг, машины зураг', () => {
  it('багасгах хэмжээ: урт тал 1600, харьцаа хэвээр, томруулахгүй, 0 болохгүй', () => {
    expect(fitInside(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitInside(3000, 4000)).toEqual({ width: 1200, height: 1600 });
    expect(fitInside(800, 600)).toEqual({ width: 800, height: 600 });
    expect(fitInside(20_000, 2)).toEqual({ width: 1600, height: 1 });
  });

  it('жагсаах, нэмэх (байт, image/jpeg), устгах', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ data: [photo] }))
      .mockResolvedValueOnce(ok(photo, 201))
      .mockResolvedValueOnce(ok(null, 204));
    const blob = new Blob(['x']);
    expect(await listPhotos(P, f)).toHaveLength(1);
    expect((await addPhoto(P, blob, f)).id).toBe('x1');
    await deletePhoto(P, 'x1', f);
    expect(f.mock.calls.map(([u, i]) => [u, i?.method ?? 'GET'])).toEqual([
      ['/api/v1/places/p1/photos', 'GET'],
      ['/api/v1/places/p1/photos', 'POST'],
      ['/api/v1/places/p1/photos/x1', 'DELETE'],
    ]);
    expect(f.mock.calls[1]?.[1]).toMatchObject({ body: blob, headers: { 'content-type': 'image/jpeg' } });
    expect(photoUrl(P, 'x1')).toBe('/api/v1/places/p1/photos/x1');
    expect(photoUrl({ kind: 'units', id: 'u1' }, 'x1')).toBe('/api/v1/units/u1/photos/x1');
  });

  it('сан унтарсан → 503 статустай алдаа', async () => {
    const f = vi.fn<typeof fetch>().mockResolvedValue(ok({ code: 'service_unavailable' }, 503));
    await expect(addPhoto(P, new Blob(['x']), f)).rejects.toMatchObject({ status: 503 });
  });
});
