// Мессеж бүрт store-ийг шинэчлэхгүй: машин бүрийн хамгийн шинэ цэгийг цуглуулж, тогтмол хугацаанд нэг
// удаа `upsert` хийнэ (docs/15: WebSocket-ийн шинэчлэлийг багцлах). Store-ийн `upsert` хуучин цэгийг үл тооно.
import type { UnitState } from '@/units/unit-state';

export const FLUSH_INTERVAL_MS = 1000;

const time = (s: UnitState): number => (s.device_time ? Date.parse(s.device_time) : 0);

export class PositionBuffer {
  private pending = new Map<string, UnitState>();

  add(list: readonly UnitState[]): void {
    for (const s of list) {
      const prev = this.pending.get(s.unit_id);
      if (!prev || time(s) >= time(prev)) this.pending.set(s.unit_id, s);
    }
  }

  /** Цуглуулснаа буцааж, хоосолно. */
  drain(): UnitState[] {
    if (this.pending.size === 0) return [];
    const out = [...this.pending.values()];
    this.pending = new Map();
    return out;
  }

  get size(): number {
    return this.pending.size;
  }
}
