import { describe, expect, it, vi } from 'vitest';
import { addOrderFile, addProof, getOrder, orderFileUrl } from '@/orders/orders-api';
import { distanceText } from '@/orders/ProofSection';
import { myPermissions, tableBlocked } from '@/reports/reports-api';

const ok = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const proof = {
  id: 'p1', version: 1, current: true, attempt: 1, recipient: 'Бат', note: null, reason: null, photos: ['f1'], signature: null,
  location: { lat: 47.9, lon: 106.9, source: 'unit', accuracy_m: null }, distance_m: 40, far: false, actor: 'Д',
  delivered_at: '2026-12-22T00:00:00Z', recorded_at: '2026-12-22T00:00:00Z',
}; // prettier-ignore

describe('хүргэлтийн баталгаа', () => {
  it('файлыг өөрийнх нь төрлөөр илгээж, id-г баталгаанд хавсаргана', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ id: 'f1' }, 201))
      .mockResolvedValueOnce(ok(proof, 201));
    const png = new Blob(['x'], { type: 'image/png' });
    expect(await addOrderFile('o1', png, f)).toBe('f1');
    const input = { recipient: 'Бат', note: null, photos: ['f1'], signature: null, action_id: 'a' };
    expect(await addProof('o1', input, f)).toMatchObject({ version: 1, current: true });
    expect(f.mock.calls.map(([u]) => u)).toEqual(['/api/v1/orders/o1/files', '/api/v1/orders/o1/proofs']);
    expect(f.mock.calls[0]?.[1]).toMatchObject({ body: png, headers: { 'content-type': 'image/png' } });
    expect(JSON.parse(f.mock.calls[1]?.[1]?.body as string)).toEqual(input);
    expect(orderFileUrl('o1', 'f1')).toBe('/api/v1/orders/o1/files/f1');
  });
  it('баталгаагүй хариу (хуучин сервер) бол алдаа', async () => {
    await expect(getOrder('o1', vi.fn<typeof fetch>().mockResolvedValue(ok({ id: 'o1' })))).rejects.toThrow();
  });
  it('зай', () => {
    expect([40, 999, 1240, 12_600].map(distanceText)).toEqual(['40 м', '999 м', '1.2 км', '13 км']);
  });
});

describe('тайлангийн хүснэгтийн эрх', () => {
  it('эрхгүй хүснэгт шалтгаантай; эрхээ мэдэхгүй бол хориглохгүй', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ permissions: ['positions.view'] }))
      .mockResolvedValueOnce(ok({}, 500));
    const mine = await myPermissions(f);
    expect(tableBlocked('routes', mine, null)).toBe('Захиалга харах эрх хэрэгтэй');
    expect(tableBlocked('events', mine, null)).toBeNull();
    expect(tableBlocked('summary', new Set(), null)).toBeNull();
    const unknown = await myPermissions(f);
    expect(unknown).toBeNull();
    expect(tableBlocked('routes', unknown, null)).toBeNull();
  });
});
