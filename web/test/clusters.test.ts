import { describe, expect, it } from 'vitest';
import { CLUSTER_SIZES, parseRingId, RING_SLOTS, ringImageExpression } from '@/units/cluster-image';
import { splitPinned } from '@/units/units-layer';

describe('бүлгийн бөмбөлгийн зураг', () => {
  it('ID-г задлана; нийлбэр 12-оос хэтэрвэл зогссоныг багасгана', () => {
    expect(parseRingId('cluster-ring:6:4:1')).toEqual({ moving: 6, stopped: 4, size: 1 });
    expect(parseRingId('cluster-ring:7:6:0')).toEqual({ moving: 7, stopped: 5, size: 0 });
    expect(parseRingId(`cluster-ring:${String(RING_SLOTS)}:0:2`)).toEqual({ moving: 12, stopped: 0, size: 2 });
  });

  it('буруу ID → null', () => {
    for (const bad of [
      'unit-icon:car:ffffff',
      'cluster-ring:1:2',
      'cluster-ring:1:2:3',
      `cluster-ring:13:0:0`,
      'cluster-ring:-1:0:0',
      'cluster-ring:1.5:0:0',
      'cluster-ring:a:b:c',
    ]) {
      expect(parseRingId(bad), bad).toBeNull();
    }
    expect(CLUSTER_SIZES).toHaveLength(3);
  });

  it('expression нь moving/stopped/point_count-оос ID бүтээнэ', () => {
    const e = JSON.stringify(ringImageExpression());
    expect(e).toContain('"cluster-ring:"');
    expect(e).toContain('"moving"');
    expect(e).toContain('"stopped"');
    expect(e).toContain('"point_count"');
  });
});

describe('сонгосон машиныг бүлгээс гаргах', () => {
  const fc = {
    type: 'FeatureCollection' as const,
    features: [{ properties: { id: 'a' } }, { properties: { id: 'b' } }, { properties: { id: 'c' } }],
  };

  it('pinned байхгүй бол бүгд бүлэглэх хэсэгт', () => {
    const { rest, pinnedFc } = splitPinned(fc, null);
    expect(rest.features).toHaveLength(3);
    expect(pinnedFc.features).toHaveLength(0);
  });

  it('сонгосон машин зөвхөн pinned хэсэгт', () => {
    const { rest, pinnedFc } = splitPinned(fc, 'b');
    expect(rest.features.map((f) => f.properties.id)).toEqual(['a', 'c']);
    expect(pinnedFc.features.map((f) => f.properties.id)).toEqual(['b']);
  });
});
