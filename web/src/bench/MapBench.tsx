'use client';
// Хэмжилтийн хуудас: /dev/map-bench?engine=geojson|diff|deck&n=20000&seconds=15. Үр дүн: <pre id="bench-result">
// ба window.__benchResult (JSON). Production-д хуудас 404 (page.tsx).
import type { Map as MlMap } from 'maplibre-gl';
import { useCallback, useState } from 'react';
import MongoliaMap from '@/map/MongoliaMap';
import { type BenchResult, deckRenderer, diffRenderer, type Engine, Fleet, geojsonRenderer, measure } from './map-bench';

interface Props {
  engine: Engine;
  n: number;
  seconds: number;
}

export default function MapBench({ engine, n, seconds }: Props) {
  const [result, setResult] = useState<BenchResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onReady = useCallback(
    (map: MlMap) => {
      void (async () => {
        const fleet = new Fleet(n);
        const render =
          engine === 'deck' ? await deckRenderer(map, fleet) : engine === 'diff' ? diffRenderer(map, fleet) : geojsonRenderer(map, fleet);
        // Анхны өгөгдөл worker-т боловсруулагдаж, tile-ууд ачаалагдтал хүлээнэ.
        // deck-ийн тусдаа canvas газрын зургийг дахин зуруулдаггүй — idle-ийг хүлээхийн тулд нэг кадр хүчээр.
        await new Promise<void>((r) => {
          map.once('idle', () => { r(); });
          map.triggerRepaint();
        });
        const res = await measure(map, engine, fleet, render, seconds);
        (window as Window & { __benchResult?: BenchResult }).__benchResult = res;
        setResult(res);
      })().catch((err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
      });
    },
    [engine, n, seconds],
  );

  return (
    <main style={{ height: '100vh', position: 'relative' }}>
      <MongoliaMap show3DButton={false} onReady={onReady} />
      <pre
        id="bench-result"
        style={{ position: 'absolute', top: 10, left: 10, margin: 0, padding: 8, background: '#fffc', font: '12px monospace' }}
      >
        {error ? `алдаа: ${error}` : result ? JSON.stringify(result, null, 1) : `хэмжиж байна: ${engine}, ${String(n)} цэг…`}
      </pre>
    </main>
  );
}
