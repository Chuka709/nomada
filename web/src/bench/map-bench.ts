// Газрын зургийн машины давхаргын хэмжилт (docs/15 «20k/100k хөдөлгөөнт цэгээр хэмжиж ADR»). Хөтөч дээр
// ажиллана: N цэг 1 сек тутам бүгд хөдөлнө (хамгийн муу тохиолдол), камер кадр бүрт эргэнэ (байнгын
// дахин зурал — хэрэглэгч pan/zoom хийж буйтай адил). Хэмжинэ: кадрын хугацаа (rAF), long task, шинэчлэлийн
// main-thread хугацаа, JS heap.
import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';

export type Engine = 'geojson' | 'diff' | 'deck';

export interface BenchResult {
  engine: Engine;
  n: number;
  seconds: number;
  fps: number;
  frameP50Ms: number;
  frameP95Ms: number;
  frameP99Ms: number;
  frameMaxMs: number;
  /** 50 мс-ээс урт кадрын эзлэх хувь — мэдрэгдэх гацалт. */
  jankPct: number;
  longTasks: number;
  longTaskMaxMs: number;
  updates: number;
  updateP50Ms: number;
  updateMaxMs: number;
  heapMb: number | null;
  userAgent: string;
}

/** Монголын нутаг (ойролцоогоор) — цэгүүд хотуудын орчимд биш, жигд тархана. */
const BBOX = { w: 88, e: 119.5, s: 41.8, n: 52 } as const;

/** Детерминист санамсаргүй (давтагдах хэмжилт). */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** N цэгийн байрлал (lon, lat) ба чиглэл; `step()` бүгдийг ~1 сек-ийн замаар хөдөлгөнө. */
export class Fleet {
  readonly positions: Float32Array;
  readonly status: Uint8Array;
  private readonly heading: Float32Array;

  constructor(readonly n: number) {
    const r = rng(42);
    this.positions = new Float32Array(n * 2);
    this.heading = new Float32Array(n);
    this.status = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      this.positions[i * 2] = BBOX.w + r() * (BBOX.e - BBOX.w);
      this.positions[i * 2 + 1] = BBOX.s + r() * (BBOX.n - BBOX.s);
      this.heading[i] = r() * Math.PI * 2;
      this.status[i] = r() < 0.7 ? 0 : r() < 0.5 ? 1 : 2;
    }
  }

  step(): void {
    // 60 км/ц ≈ 0.00015° сек-д; харагдахуйц байлгахын тулд 20 дахин томсгоно.
    const d = 0.003;
    for (let i = 0; i < this.n; i++) {
      const h = (this.heading[i] ?? 0) + 0.05;
      this.heading[i] = h;
      this.positions[i * 2] = (this.positions[i * 2] ?? 0) + Math.cos(h) * d;
      this.positions[i * 2 + 1] = (this.positions[i * 2 + 1] ?? 0) + Math.sin(h) * d;
    }
  }

  lon(i: number): number {
    return this.positions[i * 2] ?? 0;
  }

  lat(i: number): number {
    return this.positions[i * 2 + 1] ?? 0;
  }
}

const STATUS = ['moving', 'stopped', 'offline'] as const;
const STATUS_RGB: [number, number, number][] = [
  [22, 163, 74],
  [37, 99, 235],
  [156, 163, 175],
];

/** Нэг хувилбар: давхаргыг нэмж, `update()` бүрт fleet-ийн одоогийн байрлалыг газрын зурагт оруулна. */
export interface Renderer {
  update(): Promise<void> | void;
  dispose(): void;
}

function featureCollection(f: Fleet): GeoJSON.FeatureCollection<GeoJSON.Point> {
  const features = new Array<GeoJSON.Feature<GeoJSON.Point>>(f.n);
  for (let i = 0; i < f.n; i++) {
    features[i] = {
      type: 'Feature',
      id: i,
      geometry: { type: 'Point', coordinates: [f.lon(i), f.lat(i)] },
      properties: { status: STATUS[f.status[i] ?? 0] },
    };
  }
  return { type: 'FeatureCollection', features };
}

const CIRCLE_PAINT = {
  'circle-color': ['match', ['get', 'status'], 'moving', '#16a34a', 'stopped', '#2563eb', '#9ca3af'],
  'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 4, 10, 7, 14, 9],
  'circle-stroke-color': '#ffffff',
  'circle-stroke-width': 1.5,
} as const;

/** Одоогийн арга (units-layer.ts): бүтэн FeatureCollection-ийг setData. */
export function geojsonRenderer(map: MlMap, f: Fleet): Renderer {
  map.addSource('bench', { type: 'geojson', data: featureCollection(f) });
  map.addLayer({ id: 'bench', type: 'circle', source: 'bench', paint: CIRCLE_PAINT as never });
  return {
    update: () => {
      void map.getSource<GeoJSONSource>('bench')?.setData(featureCollection(f));
    },
    dispose: () => {
      map.removeLayer('bench');
      map.removeSource('bench');
    },
  };
}

/** MapLibre-ийн diff шинэчлэл (updateData): зөвхөн геометр. */
export function diffRenderer(map: MlMap, f: Fleet): Renderer {
  map.addSource('bench', { type: 'geojson', data: featureCollection(f) });
  map.addLayer({ id: 'bench', type: 'circle', source: 'bench', paint: CIRCLE_PAINT as never });
  return {
    update: () => {
      const update = new Array<{ id: number; newGeometry: GeoJSON.Point }>(f.n);
      for (let i = 0; i < f.n; i++) {
        update[i] = { id: i, newGeometry: { type: 'Point', coordinates: [f.lon(i), f.lat(i)] } };
      }
      void map.getSource<GeoJSONSource>('bench')?.updateData({ update });
    },
    dispose: () => {
      map.removeLayer('bench');
      map.removeSource('bench');
    },
  };
}

/**
 * deck.gl ScatterplotLayer (MapboxOverlay): binary attribute, GPU-д шууд. `interleaved: false` — deck 9.4
 * нь MapLibre 6-ийн custom layer-тэй нийцэхгүй (render-д `height` алдаа), тиймээс тусдаа canvas давхарга.
 */
export async function deckRenderer(map: MlMap, f: Fleet): Promise<Renderer> {
  const [{ MapboxOverlay }, { ScatterplotLayer }] = await Promise.all([
    import('@deck.gl/mapbox'),
    import('@deck.gl/layers'),
  ]);
  const colors = new Uint8Array(f.n * 3);
  for (let i = 0; i < f.n; i++) colors.set(STATUS_RGB[f.status[i] ?? 0] ?? [0, 0, 0], i * 3);
  let version = 0;
  const layer = () =>
    new ScatterplotLayer({
      id: 'bench',
      data: {
        length: f.n,
        attributes: {
          getPosition: { value: f.positions, size: 2 },
          getFillColor: { value: colors, size: 3, normalized: true },
        },
      },
      radiusUnits: 'pixels',
      getRadius: 5,
      stroked: true,
      getLineColor: [255, 255, 255],
      lineWidthUnits: 'pixels',
      getLineWidth: 1.5,
      updateTriggers: { getPosition: version },
    });
  const overlay = new MapboxOverlay({ interleaved: false, layers: [layer()] });
  map.addControl(overlay);
  return {
    update: () => {
      version++;
      overlay.setProps({ layers: [layer()] });
    },
    dispose: () => {
      map.removeControl(overlay);
    },
  };
}

function pct(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? 0;
}

const round = (x: number) => Math.round(x * 10) / 10;

/**
 * `seconds` хугацаанд: кадр бүрт камер эргэнэ, сек тутам бүх цэг хөдөлнө. Эхний 2 сек-ийг (дулааралт)
 * тооцохгүй.
 */
export async function measure(map: MlMap, engine: Engine, fleet: Fleet, render: Renderer, seconds: number): Promise<BenchResult> {
  const frames: number[] = [];
  const updates: number[] = [];
  const longTasks: number[] = [];
  const obs =
    typeof PerformanceObserver !== 'undefined' && PerformanceObserver.supportedEntryTypes.includes('longtask')
      ? new PerformanceObserver((list) => {
          for (const e of list.getEntries()) longTasks.push(e.duration);
        })
      : null;

  const warmup = 2000;
  const start = performance.now();
  let measuring = false;
  let last = start;
  let nextUpdate = start + 1000;
  let bearing = map.getBearing();

  await new Promise<void>((done) => {
    const tick = (now: number) => {
      const elapsed = now - start;
      if (!measuring && elapsed >= warmup) {
        measuring = true;
        obs?.observe({ type: 'longtask', buffered: false });
        last = now;
      } else if (measuring) {
        frames.push(now - last);
        last = now;
      }
      if (now >= nextUpdate) {
        nextUpdate += 1000;
        const t0 = performance.now();
        fleet.step();
        void render.update();
        if (measuring) updates.push(performance.now() - t0);
      }
      bearing = (bearing + 0.3) % 360;
      map.setBearing(bearing);
      if (elapsed < warmup + seconds * 1000) requestAnimationFrame(tick);
      else done();
    };
    requestAnimationFrame(tick);
  });
  obs?.disconnect();

  const total = frames.reduce((a, b) => a + b, 0);
  const sorted = [...frames].sort((a, b) => a - b);
  const up = [...updates].sort((a, b) => a - b);
  const mem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  return {
    engine,
    n: fleet.n,
    seconds,
    fps: round((frames.length * 1000) / Math.max(1, total)),
    frameP50Ms: round(pct(sorted, 0.5)),
    frameP95Ms: round(pct(sorted, 0.95)),
    frameP99Ms: round(pct(sorted, 0.99)),
    frameMaxMs: round(sorted[sorted.length - 1] ?? 0),
    jankPct: round((frames.filter((x) => x > 50).length * 100) / Math.max(1, frames.length)),
    longTasks: longTasks.length,
    longTaskMaxMs: round(Math.max(0, ...longTasks)),
    updates: updates.length,
    updateP50Ms: round(pct(up, 0.5)),
    updateMaxMs: round(up[up.length - 1] ?? 0),
    heapMb: mem ? round(mem.usedJSHeapSize / 2 ** 20) : null,
    userAgent: navigator.userAgent,
  };
}
