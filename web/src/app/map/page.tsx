import type { Metadata } from 'next';
import MongoliaMap from '@/map/MongoliaMap';

export const metadata: Metadata = { title: 'Газрын зураг — Nomada' };

// Server Component (docs/14); газрын зураг өөрөө client компонент.
export default function MapPage() {
  return (
    <main style={{ height: '100vh' }}>
      <MongoliaMap />
    </main>
  );
}
