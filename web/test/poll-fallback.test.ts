import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPollFallback } from '@/realtime/poll-fallback';
import { AuthRequiredError, type loadAllStates } from '@/units/load-states';
import type { UnitState } from '@/units/unit-state';
import { createUnitsStore } from '@/units/units-store';

const U1 = '019b76e9-ea43-79a3-b257-2cd6c128c5c7';
const state = (t: string, lat = 47.9): UnitState => ({
  unit_id: U1,
  device_time: t,
  moving: true,
  position: { lat, lon: 106.9, speed_kmh: 40, course_deg: 0 },
  connection: { status: 'online', last_message_at: t },
}) as unknown as UnitState;

type Load = typeof loadAllStates;
const loader = (...results: (UnitState[] | Error)[]): Load & { calls: number } => {
  const fn = Object.assign(
    vi.fn(() => {
      const r = results[Math.min(fn.calls, results.length - 1)];
      fn.calls += 1;
      return r instanceof Error ? Promise.reject(r) : Promise.resolve({ states: r ?? [], rejected: 0 });
    }),
    { calls: 0 },
  );
  return fn;
};

describe('createPollFallback', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('start → тэр дороо, дараа нь интервал бүрт татаж upsert хийнэ; stop → зогсоно', async () => {
    const store = createUnitsStore();
    const load = loader([state('2026-12-15T10:00:00Z')], [state('2026-12-15T10:00:10Z', 48)]);
    const poll = createPollFallback(store, () => undefined, load, 10_000);
    poll.start();
    poll.start(); // давхар start — нэг л таймер
    expect(poll.active).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(load.calls).toBe(1);
    expect(store.getState().units.get(U1)?.position?.lat).toBe(47.9);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(load.calls).toBe(2);
    expect(store.getState().units.get(U1)?.position?.lat).toBe(48);
    poll.stop();
    expect(poll.active).toBe(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(load.calls).toBe(2);
  });

  it('хуучин цэг бодит цагийн шинийг дарахгүй (upsert)', async () => {
    const store = createUnitsStore();
    store.getState().replaceAll([state('2026-12-15T10:00:30Z', 49)]);
    const poll = createPollFallback(store, () => undefined, loader([state('2026-12-15T10:00:00Z')]), 10_000);
    poll.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().units.get(U1)?.position?.lat).toBe(49);
    poll.stop();
  });

  it('stop-ийн дараа ирсэн хариуг оруулахгүй', async () => {
    const store = createUnitsStore();
    let resolve: (v: { states: UnitState[]; rejected: number }) => void = () => undefined;
    const load = vi.fn(() => new Promise<{ states: UnitState[]; rejected: number }>((r) => (resolve = r)));
    const poll = createPollFallback(store, () => undefined, load, 10_000);
    poll.start();
    poll.stop();
    resolve({ states: [state('2026-12-15T10:00:00Z')], rejected: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().units.size).toBe(0);
  });

  it('алдаа → дараагийн интервалд дахин; 401 → зогсоож нэвтрэх рүү', async () => {
    const store = createUnitsStore();
    const onAuth = vi.fn();
    const load = loader(new Error('503'), new AuthRequiredError());
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const poll = createPollFallback(store, onAuth, load, 10_000);
    poll.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(poll.active).toBe(true);
    expect(warn).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onAuth).toHaveBeenCalledOnce();
    expect(poll.active).toBe(false);
    warn.mockRestore();
  });
});
