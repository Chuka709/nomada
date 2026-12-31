// Хуваалцах холбоосын үе шат (ADR-0054): байршил хэзээ харагдахыг үүгээр тогтооно.
import { describe, expect, it } from 'vitest';
import { phaseOf } from '../../src/share/shared-location.controller';

const at = new Date();
const base = { is_order: true, status: 'assigned', started_at: null, finished_at: null, arrived_at: null };

describe('хуваалцах холбоосын үе шат', () => {
  it.each([
    [{ is_order: false, status: null }, 'live'],
    [{ status: 'new' }, 'waiting'],
    [{}, 'waiting'],
    [{ started_at: at }, 'on_way'],
    [{ status: 'in_progress' }, 'on_way'],
    [{ started_at: at, arrived_at: at }, 'arrived'],
    [{ started_at: at, finished_at: at }, 'waiting'],
    [{ status: 'delivered', started_at: at, arrived_at: at }, 'delivered'],
    [{ status: 'failed', started_at: at }, 'failed'],
    [{ status: 'cancelled', started_at: at }, 'cancelled'],
  ])('%j → %s', (r, phase) => {
    expect(phaseOf({ ...base, ...r })).toBe(phase);
  });
});
