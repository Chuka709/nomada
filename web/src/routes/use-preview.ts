import { useEffect, useMemo, useState } from 'react';
import { type Draft, toPreview } from './route-draft';
import { type Preview, previewRoute } from './routes-api';

interface Result {
  body: string;
  /** Цэгийн түлхүүр → тооцоо: дараалал солигдож, шинэ тооцоо ирэх хооронд хуучныг бүдгээр харуулна. */
  stops: Map<string, Preview['stops'][number]>;
  preview: Preview | null;
  error: string | null;
}
export interface PreviewState {
  busy: boolean;
  preview: Preview | null;
  stops: ReadonlyMap<string, Preview['stops'][number]>;
  error: string | null;
}
const NONE: PreviewState['stops'] = new Map();

/** Засах явцад зам, цагийг тооцно: өөрчлөлт зогссоноос хойш 400 мс; хоцорсон хариуг хэрэгсэхгүй. */
export function usePreview(draft: Draft | null, tz: string | null, onError: (err: unknown) => string): PreviewState {
  const [result, setResult] = useState<Result | null>(null);
  const body = useMemo(
    () =>
      draft && tz && draft.date && draft.time && draft.stops.length > 0 ? JSON.stringify(toPreview(draft, tz)) : null,
    [draft, tz],
  );
  const keys = draft?.stops.map((s) => s.key).join(' ') ?? '';
  useEffect(() => {
    if (body === null) return;
    let cancelled = false;
    const t = setTimeout(() => {
      previewRoute(JSON.parse(body) as ReturnType<typeof toPreview>).then(
        (p) => {
          if (cancelled) return;
          const stops = new Map(
            keys.split(' ').flatMap((k, i) => {
              const s = p.stops[i];
              return s ? [[k, s] as const] : [];
            }),
          );
          setResult({ body, stops, preview: p, error: null });
        },
        (err: unknown) => {
          if (!cancelled) setResult({ body, stops: new Map(), preview: null, error: onError(err) });
        },
      );
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [body, keys, onError]);
  if (body === null || !result) return { busy: body !== null, preview: null, stops: NONE, error: null };
  return { busy: result.body !== body, preview: result.preview, stops: result.stops, error: result.error };
}
