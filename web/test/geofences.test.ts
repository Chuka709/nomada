import { describe, expect, it, vi } from 'vitest';
import { editorReducer, type EditorAction, type EditorState, startEditor } from '../src/geofences/editor-state';
import {
  canEditGeofences,
  createGeofence,
  type Geofence,
  GeofencesError,
  listGeofences,
  matchGeofences,
} from '../src/geofences/geofence-api';
import {
  circleRing,
  corridorRing,
  distance,
  formatArea,
  formatLength,
  type LngLat,
  radiusHandle,
  ringArea,
  selfIntersects,
  toGeometry,
  toShape,
} from '../src/geofences/geometry';

const UB: LngLat = [106.9, 47.9];
const run = (s: EditorState, ...actions: EditorAction[]): EditorState => actions.reduce(editorReducer, s);
const add = (at: LngLat): EditorAction => ({ type: 'add', at });
const A: LngLat = [106.9, 47.9];
const B: LngLat = [106.92, 47.9];
const C: LngLat = [106.92, 47.91];
const D: LngLat = [106.9, 47.91];
const geofence = (g: Partial<Geofence>): Geofence => ({
  id: 'a',
  name: 'x',
  kind: 'polygon',
  geometry: { type: 'Polygon', coordinates: [[A, B, C, A]] },
  ...g,
});

describe('геометр', () => {
  it('тойргийн бүх цэг төвөөс радиусын зайд, талбай πr²-тэй ойролцоо', () => {
    const ring = circleRing(UB, 1000);
    for (const p of ring) expect(Math.abs(distance(UB, p) - 1000)).toBeLessThan(2);
    expect(ringArea(ring.slice(0, -1)) / (Math.PI * 1e6)).toBeCloseTo(1, 1);
    expect(distance(UB, radiusHandle(UB, 5000))).toBeCloseTo(5000, -1);
  });

  it('замын хүрээ: талбай ≈ урт × өргөн + төгсгөлийн хагас тойргууд; тэнхлэгээс хагас өргөнд', () => {
    const line: LngLat[] = [A, B];
    const len = distance(A, B);
    const ring = corridorRing(line, 100);
    expect(ring[0]).toEqual(ring.at(-1));
    const expected = len * 100 + Math.PI * 50 ** 2;
    expect(ringArea(ring.slice(0, -1)) / expected).toBeCloseTo(1, 2);
    expect(selfIntersects(ring.slice(0, -1))).toBe(false);
    // Хойд, өмнөд захын зай.
    const lats = ring.map((p) => p[1]);
    expect(distance([A[0], Math.max(...lats)], A)).toBeCloseTo(50, 0);
    expect(distance([A[0], Math.min(...lats)], A)).toBeCloseTo(50, 0);
  });

  it('замын хүрээ: эргэлт, давхардсан цэг, буцсан зам дээр NaN гарахгүй', () => {
    for (const pts of [
      [A, B, C],
      [A, A, B],
      [A, B, A],
      [A, A],
    ] as LngLat[][]) {
      const ring = corridorRing(pts, 200);
      expect(ring.length).toBeGreaterThan(8);
      expect(ring.flat().every(Number.isFinite)).toBe(true);
    }
  });

  it('өөрөө огтлолцсон хүрээг илрүүлнэ', () => {
    expect(selfIntersects([A, B, C, D])).toBe(false);
    expect(selfIntersects([A, C, B, D])).toBe(true);
    expect(selfIntersects([A, B, C])).toBe(false);
  });

  it('хэлбэр ↔ GeoJSON; нүхтэй, олон хэсэгтэйг зураг дээр засахгүй', () => {
    const g = geofence({});
    const s = toShape(g);
    expect(s?.points).toEqual([A, B, C]);
    expect(s && toGeometry(s)).toEqual(g.geometry);
    expect(
      toShape(
        geofence({
          geometry: {
            type: 'Polygon',
            coordinates: [
              [A, B, C, A],
              [A, B, C, A],
            ],
          },
        }),
      ),
    ).toBeNull();
    expect(toShape(geofence({ geometry: { type: 'MultiPolygon', coordinates: [[[A, B, C, A]]] } }))).toBeNull();
    const c = toShape(geofence({ kind: 'circle', geometry: { type: 'Point', coordinates: A }, radius_m: 70 }));
    expect(c).toMatchObject({ points: [A], radius: 70 });
  });

  it('хэмжээний бичвэр', () => {
    expect(formatArea(950)).toBe('950 м²');
    expect(formatArea(45_000)).toBe('4.5 га');
    expect(formatArea(4_820_000)).toBe('4.82 км²');
    expect(formatLength(999)).toBe('999 м');
    expect(formatLength(9410)).toBe('9.41 км');
  });
});

describe('засварлагч', () => {
  it('олон өнцөгт: 3-аас цөөн цэгтэй дуусахгүй; дууссаны дараа дарахад цэг нэмэгдэхгүй', () => {
    let s = run(startEditor(null), add(A), add(B), { type: 'finish' });
    expect(s.drawing).toBe(true);
    s = run(s, add(C), { type: 'finish' }, add(D));
    expect(s.drawing).toBe(false);
    expect(s.shape.points).toEqual([A, B, C]);
  });

  it('тойрог: нэг даралтаар төв тавигдаж зурах горим дуусна; радиус чирэлтээр', () => {
    let s = run(startEditor(null), { type: 'kind', kind: 'circle' }, add(A));
    expect(s).toMatchObject({ drawing: false, shape: { points: [A], radius: 200 } });
    s = run(s, { type: 'grab' }, { type: 'resize', at: radiusHandle(A, 640) });
    expect(s.shape.radius).toBe(640);
    s = run(s, { type: 'undo' });
    expect(s.shape.radius).toBe(200);
    expect(run(s, { type: 'radius', value: 9e9 }).shape.radius).toBe(100_000);
  });

  it('чирэх, дунд цэг, устгах, буцаах', () => {
    const s0 = startEditor({ kind: 'polygon', points: [A, B, C], radius: 1, width: 1 });
    const moved = run(s0, { type: 'grab' }, { type: 'move', index: 0, at: D }, { type: 'move', index: 0, at: UB });
    expect(moved.shape.points[0]).toEqual(UB);
    // Олон алхамт чирэлт — нэг буцаалт.
    expect(run(moved, { type: 'undo' }).shape.points).toEqual([A, B, C]);
    const ins = run(s0, { type: 'insert', index: 3, at: D });
    expect(ins.shape.points).toEqual([A, B, C, D]);
    expect(ins.selected).toBe(3);
    expect(run(ins, { type: 'remove', index: 3 }).shape.points).toEqual([A, B, C]);
    expect(run(s0, { type: 'remove', index: 0 })).toBe(s0);
  });

  it('хэлбэр солиход зурсан зүйл буцаалтаар сэргэнэ; радиус бичих нь нэг алхам', () => {
    const s = run(startEditor(null), add(A), add(B), add(C), { type: 'finish' }, { type: 'kind', kind: 'corridor' });
    expect(s).toMatchObject({ drawing: true, shape: { points: [], kind: 'corridor' } });
    expect(run(s, { type: 'undo' })).toMatchObject({ drawing: false, shape: { points: [A, B, C], kind: 'polygon' } });
    const w = run(s, { type: 'width', value: 5 }, { type: 'width', value: 50 });
    expect(run(w, { type: 'undo' }).shape.width).toBe(100);
  });
});

describe('API client', () => {
  const res = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('бүх хуудсыг дараалан татна', async () => {
    const f = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(res({ data: [geofence({ id: '1' })], next_cursor: 'c+1' }))
      .mockResolvedValueOnce(res({ data: [geofence({ id: '2' })], next_cursor: null }));
    expect((await listGeofences(f)).map((g) => g.id)).toEqual(['1', '2']);
    expect(f.mock.calls[1]?.[0]).toBe('/api/v1/geofences?limit=1000&after=c%2B1');
  });

  it('алдааны мессеж, буруу хариу', async () => {
    const input = {
      name: 'x',
      kind: 'circle',
      geometry: { type: 'Point', coordinates: A },
      color: null,
      description: null,
    } as const;
    const bad = vi.fn<typeof fetch>().mockResolvedValue(res({ detail: 'geometry: огтлолцсон' }, 422));
    await expect(createGeofence(input, bad)).rejects.toMatchObject({ message: 'geometry: огтлолцсон', status: 422 });
    const denied = vi.fn<typeof fetch>().mockResolvedValue(res({ detail: 'Forbidden' }, 403));
    await expect(createGeofence(input, denied)).rejects.toThrow('эрх танд алга');
    const odd = vi.fn<typeof fetch>().mockResolvedValue(res({ id: 1 }));
    await expect(createGeofence(input, odd)).rejects.toBeInstanceOf(GeofencesError);
  });

  it('эрх: geofences.edit; алдаа бол зөвхөн харах', async () => {
    expect(
      await canEditGeofences(vi.fn<typeof fetch>().mockResolvedValue(res({ permissions: ['geofences.edit'] }))),
    ).toBe(true);
    expect(await canEditGeofences(vi.fn<typeof fetch>().mockResolvedValue(res({ permissions: [] })))).toBe(false);
    expect(await canEditGeofences(vi.fn<typeof fetch>().mockRejectedValue(new Error('x')))).toBe(false);
  });

  it('хайлт: нэр, кодоор', () => {
    const l = [geofence({ id: '1', name: 'Уурхай' }), geofence({ id: '2', name: 'Агуулах', external_id: 'WH-7' })];
    expect(matchGeofences(l, '').map((g) => g.id)).toEqual(['2', '1']);
    expect(matchGeofences(l, 'wh').map((g) => g.id)).toEqual(['2']);
    expect(matchGeofences(l, 'УУР').map((g) => g.id)).toEqual(['1']);
  });
});
