import { useCallback, useEffect, useState } from 'react';
import { errorText } from './api';

export interface Loaded<T> {
  data: T | null;
  error: string | null;
  reload: () => void;
}

/** `load` тогтвортой байна (`useCallback`): солигдвол өмнөх өгөгдөл, хоцорсон хариу хоёул хаягдана. */
export function useLoad<T>(load: () => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ load: () => Promise<T>; data: T | null; error: string | null }>({
    load,
    data: null,
    error: null,
  });
  const [n, setN] = useState(0);
  useEffect(() => {
    let cancelled = false;
    load().then(
      (data) => {
        if (!cancelled) setState({ load, data, error: null });
      },
      (err: unknown) => {
        const error = errorText(err);
        if (!cancelled) setState((s) => ({ load, data: s.load === load ? s.data : null, error }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load, n]);
  const reload = useCallback(() => {
    setN((x) => x + 1);
  }, []);
  return state.load === load ? { data: state.data, error: state.error, reload } : { data: null, error: null, reload };
}
