import { describe, expect, it } from 'vitest';
import { CLUSTER_SIZES, parseRingId, RING_SLOTS, ringImageExpression } from '@/units/cluster-image';
import { splitPinned } from '@/units/units-layer';

describe('бүлгийн бөмбөлгийн зураг', () => {
  it('ID-г задлана; нийлбэр 12-оос хэтэрвэл хамгийн олныг багасгана', () => {
    const ring = (moving: number, idle: number, stopped: number, no_gps: number, size: number) => ({
      moving,
      idle,
      stopped,
      no_gps,
      size,
    });
    expect(parseRingId('cluster-ring:6:1:3:1:1')).toEqual(ring(6, 1, 3, 1, 1));
    expect(parseRingId('cluster-ring:7:0:6:0:0')).toEqual(ring(6, 0, 6, 0, 0));
    // 8 машин: 5, 1, 1, 1 → 7.5, 1.5, 1.5, 1.5 бүгд дээш бөөрөнхийлөгдөнө. Цөөн нь алга болохгүй.
    expect(parseRingId('cluster-ring:8:2:2:2:0')).toEqual(ring(6, 2, 2, 2, 0));
    expect(parseRingId(`cluster-ring:${String(RING_SLOTS)}:0:0:0:2`)).toEqual(ring(12, 0, 0, 0, 2));
  });

  it('буруу ID → null', () => {
    for (const bad of [
      'unit-icon:car:ffffff',
      'cluster-ring:1:2:3:0',
      'cluster-ring:1:2:0:0:3',
      `cluster-ring:13:0:0:0:0`,
      'cluster-ring:-1:0:0:0:0',
      'cluster-ring:1.5:0:0:0:0',
      'cluster-ring:a:b:c:d:e',
    ]) {
      expect(parseRingId(bad), bad).toBeNull();
    }
    expect(CLUSTER_SIZES).toHaveLength(3);
  });

  it('expression нь төлөв бүрийн тоо, point_count-оос ID бүтээнэ', () => {
    const e = JSON.stringify(ringImageExpression());
    expect(e).toContain('"cluster-ring:"');
    expect(e).toContain('"moving"');
    expect(e).toContain('"stopped"');
    expect(e).toContain('"idle"');
    expect(e).toContain('"no_gps"');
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
