'use client';
import { useCallback, useEffect, useState } from 'react';
import { GeofencesError } from '@/geofences/geofence-api';
import { useSettingsErrors } from '@/notifications/use-settings-errors';

/** Хэрэглэгч, үүргийн хуудасны нийтлэг ачаалалт. `load` нь модулийн түвшний функц байна. */
export function useList<T>(load: () => Promise<T>) {
  const { block, handle } = useSettingsErrors();
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState<{ text: string; forbidden: boolean } | null>(null);
  const refresh = useCallback(
    () =>
      load().then(
        (r) => {
          setData(r);
          setFailed(null);
        },
        (err: unknown) => {
          setFailed({ text: handle(err), forbidden: err instanceof GeofencesError && err.status === 403 });
        },
      ),
    [load, handle],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  return { block, handle, data, failed, refresh };
}
