// Бодит цагийн холболт байхгүй үеийн нөөц (docs/12 «Эвдрэлийн үеийн зан төлөв»: Centrifugo унахад вэб 10 сек
// тутмын polling-д шилжинэ). `/api/v1/states`-ийг давтан татаж store-д `upsert` хийнэ — хуучин цэг шинийг дарахгүй.
import type { UnitsStore } from '@/units/units-store';
import { AuthRequiredError, loadAllStates } from '@/units/load-states';

export const POLL_INTERVAL_MS = 10_000;

export interface PollFallback {
  /** Polling эхлүүлнэ (аль хэдийн ажиллаж байвал юу ч хийхгүй). Эхний таталт тэр дороо. */
  start: () => void;
  /** Зогсооно; явж буй таталтын хариуг store-д оруулахгүй. */
  stop: () => void;
  readonly active: boolean;
}

export function createPollFallback(
  store: UnitsStore,
  onAuthRequired: () => void,
  load: typeof loadAllStates = loadAllStates,
  intervalMs: number = POLL_INTERVAL_MS,
): PollFallback {
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight = false;
  // Зогсоосны дараа ирсэн хариуг хаяна: start/stop бүрт өснө.
  let generation = 0;

  const tick = (): void => {
    if (inFlight) return; // удаан хариу давхцуулахгүй — дараагийн tick-д
    inFlight = true;
    const gen = generation;
    load()
      .then(({ states }) => {
        if (gen === generation) store.getState().upsert(states);
      })
      .catch((err: unknown) => {
        if (gen !== generation) return;
        if (err instanceof AuthRequiredError) {
          stopPolling();
          onAuthRequired();
          return;
        }
        // API ч түр унасан байж болно — дараагийн tick дахин оролдоно.
        console.warn('Polling: машинуудын төлөвийг татаж чадсангүй:', err);
      })
      .finally(() => {
        inFlight = false;
      });
  };

  const stopPolling = (): void => {
    if (timer === null) return;
    clearInterval(timer);
    timer = null;
    generation += 1;
  };

  return {
    start: () => {
      if (timer !== null) return;
      generation += 1;
      timer = setInterval(tick, intervalMs);
      tick();
    },
    stop: stopPolling,
    get active() {
      return timer !== null;
    },
  };
}
