import { describe, expect, it } from 'vitest';
import { simplifyIndexes } from '../../src/history/track';

const line = (n: number) => Array.from({ length: n }, (_, i) => ({ lat: 47.9, lon: 106.9 + i * 0.001 }));

describe('simplifyIndexes (Douglas–Peucker, метр)', () => {
  it('0 хүлцэл эсвэл ≤ 2 цэг — бүгд', () => {
    expect(simplifyIndexes(line(5), 0)).toEqual([0, 1, 2, 3, 4]);
    expect(simplifyIndexes(line(2), 100)).toEqual([0, 1]);
    expect(simplifyIndexes([], 100)).toEqual([]);
  });

  it('шулуун — зөвхөн төгсгөлүүд; булан — үлдэнэ', () => {
    expect(simplifyIndexes(line(50), 5)).toEqual([0, 49]);
    // 0–9 зүүн тийш, 10–19 хойш (≈ 75 м/алхам) — булангийн цэг (9) хадгалагдана.
    const corner = [
      ...Array.from({ length: 10 }, (_, i) => ({ lat: 47.9, lon: 106.9 + i * 0.001 })),
      ...Array.from({ length: 10 }, (_, i) => ({ lat: 47.9 + (i + 1) * 0.001, lon: 106.909 })),
    ];
    expect(simplifyIndexes(corner, 10)).toEqual([0, 9, 19]);
  });

  it('хүлцлээс бага хазайлт хасагдана, их нь үлдэнэ (≈ 111 м/0.001° өргөрөг)', () => {
    const pts = [
      { lat: 47.9, lon: 106.9 },
      { lat: 47.9002, lon: 106.905 },
      { lat: 47.9, lon: 106.91 },
    ];
    expect(simplifyIndexes(pts, 50)).toEqual([0, 2]);
    expect(simplifyIndexes(pts, 10)).toEqual([0, 1, 2]);
  });
});
