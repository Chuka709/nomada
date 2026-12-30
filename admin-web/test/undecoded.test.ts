import { describe, expect, it } from 'vitest';
import { canMend, reasonLabel, sortUndecoded, type UndecodedRow } from '@/devices/undecoded';

const row = (reason: string, packets: number, resolved = 0): UndecodedRow => ({
  reason,
  protocol: 'teltonika',
  decoder_version: 'v1',
  packets,
  resolved,
  devices: 1,
  last_seen: '2026-12-30T00:00:00Z',
});

describe('задраагүй пакет', () => {
  it('нөхөх боломжтой, үлдсэн ихтэй нь эхэнд', () => {
    const rows = [row('unknown_device', 900), row('parse_error', 50, 50), row('invalid_value', 9, 2)];
    expect(sortUndecoded(rows).map((r) => r.reason)).toEqual(['invalid_value', 'parse_error', 'unknown_device']);
  });

  it('шинэ шалтгаан эвдэхгүй', () => {
    expect(reasonLabel('brand_new')).toBe('brand_new');
    expect(canMend('brand_new')).toBe(false);
  });
});
