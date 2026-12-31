'use client';
// Нэг эх сурвалж: өөрөө татаж, үе үе шинэчилнэ. Нэг нь унахад бусад нь ажилласаар.
import { useCallback, useEffect, useState } from 'react';
import { GeofencesError, VIEW_ONLY } from '@/geofences/geofence-api';
import { toLogin } from '@/shell/to-login';
import { AuthRequiredError, StatesForbiddenError, type TenantBlock, TenantBlockedError } from '@/units/load-states';
import { UnitsForbiddenError } from '@/units/unit-info';

export type Source<T> =
  | { state: 'loading' }
  /** `failed` — сүүлийн шинэчлэлт амжилтгүй, өмнөх өгөгдөл хэвээр. */
  | { state: 'ready'; data: T; at: number; failed: boolean }
  /** `status` — серверийн хариу байсан бол. */
  | { state: 'failed'; status?: number | undefined }
  /** Эрхгүй эсвэл модуль нь унтраалттай: хэсэг огт харагдахгүй. */
  | { state: 'hidden' }
  | { state: 'blocked'; block: TenantBlock };

export const isForbidden = (err: unknown): boolean =>
  err instanceof StatesForbiddenError ||
  err instanceof UnitsForbiddenError ||
  (err instanceof GeofencesError && (err.status === 403 || err.status === VIEW_ONLY));

/** Алдааны дараах төлөв. */
export function afterError<T>(err: unknown, old: Source<T>): Source<T> {
  if (err instanceof TenantBlockedError) return { state: 'blocked', block: err.block };
  if (isForbidden(err)) return { state: 'hidden' };
  return old.state === 'ready'
    ? { ...old, failed: true }
    : { state: 'failed', status: err instanceof GeofencesError ? err.status : undefined };
}

/** `load` тогтмол функц байна (модулийн түвшинд). */
export function useSource<T>(load: () => Promise<T>, everyMs: number): { source: Source<T>; reload: () => void } {
  const [source, setSource] = useState<Source<T>>({ state: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let last = 0;
    let busy = false;
    const run = async () => {
      if (busy) return;
      busy = true;
      clearTimeout(timer);
      let again = true;
      try {
        const data = await load();
        if (!stopped) setSource({ state: 'ready', data, at: Date.now(), failed: false });
      } catch (err) {
        if (stopped) return;
        if (err instanceof AuthRequiredError || (err instanceof GeofencesError && err.status === 401)) {
          toLogin();
          return;
        }
        again = !(err instanceof TenantBlockedError);
        setSource((old) => afterError(err, old));
      } finally {
        busy = false;
        last = Date.now();
      }
      if (!stopped && again) timer = setTimeout(tick, everyMs);
    };
    // Далд табанд татахгүй; буцаж ирэхэд хуучирсан бол шууд татна.
    const tick = () => {
      if (document.visibilityState === 'visible') void run();
    };
    const back = () => {
      if (last > 0 && Date.now() - last >= everyMs) tick();
    };
    void run();
    document.addEventListener('visibilitychange', back);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', back);
    };
  }, [load, everyMs, version]);
  const reload = useCallback(() => {
    setVersion((v) => v + 1);
  }, []);
  return { source, reload };
}
