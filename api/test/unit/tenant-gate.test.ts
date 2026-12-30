import { describe, expect, it } from 'vitest';
import { TenantGate } from '../../src/clickhouse/tenant-gate';

describe('TenantGate', () => {
  it('нэг байгууллага өөрийн хязгаарт хүрэхэд бусдад нөлөөлөхгүй; ээлж ирсэн дарааллаар орно', async () => {
    const gate = new TenantGate(2);
    expect(await gate.enter('a', 10)).toBe(true);
    expect(await gate.enter('a', 10)).toBe(true);
    expect(await gate.enter('b', 10)).toBe(true);
    const order: number[] = [];
    const waiting = [1, 2].map(async (n) => {
      expect(await gate.enter('a', 1_000)).toBe(true);
      order.push(n);
    });
    gate.leave('a');
    await waiting[0];
    expect(order).toEqual([1]);
    gate.leave('a');
    await waiting[1];
    expect(order).toEqual([1, 2]);
  });

  it('хугацаа дуусах, цуцлагдахад байр эзлэхгүй', async () => {
    const gate = new TenantGate(1);
    expect(await gate.enter('a', 10)).toBe(true);
    expect(await gate.enter('a', 10)).toBe(false);
    const ctl = new AbortController();
    const cancelled = gate.enter('a', 1_000, ctl.signal);
    ctl.abort();
    expect(await cancelled).toBe(false);
    expect(await gate.enter('a', 1_000, ctl.signal)).toBe(false);
    gate.leave('a');
    // Орхисон хоёр хүлээлт байрыг авч үлдээгүй.
    expect(await gate.enter('a', 10)).toBe(true);
    expect(await gate.enter('a', 10)).toBe(false);
  });
});
