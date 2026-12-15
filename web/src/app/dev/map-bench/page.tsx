import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import MapBench from '@/bench/MapBench';
import type { Engine } from '@/bench/map-bench';

export const metadata: Metadata = { title: 'Газрын зургийн хэмжилт — Nomada' };
export const dynamic = 'force-dynamic';

const ENGINES: readonly Engine[] = ['geojson', 'diff', 'deck'];

// Зөвхөн хөгжүүлэлтэд (docs/15-ын хэмжилт, ADR-0012): production build-д 404. Өгөгдөл хиймэл, нэвтрэлт шаардахгүй.
export default async function MapBenchPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (process.env.NODE_ENV === 'production') notFound();
  const q = await searchParams;
  const one = (k: string) => (Array.isArray(q[k]) ? q[k][0] : q[k]);
  const engine = ENGINES.find((e) => e === one('engine')) ?? 'geojson';
  const n = Math.min(200_000, Math.max(1, Number(one('n')) || 20_000));
  const seconds = Math.min(120, Math.max(3, Number(one('seconds')) || 15));
  return <MapBench engine={engine} n={n} seconds={seconds} />;
}
