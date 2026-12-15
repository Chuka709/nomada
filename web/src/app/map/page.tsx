import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import MongoliaMap from '@/map/MongoliaMap';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';

export const metadata: Metadata = { title: 'Газрын зураг — Nomada' };
// Хэрэглэгч бүрт өөр (session) — build-ийн үед урьдчилан бэлтгэхгүй.
export const dynamic = 'force-dynamic';

// Server Component (docs/14): нэвтрээгүй бол Keycloak руу. Газрын зураг өөрөө client компонент.
export default async function MapPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/map');

  return (
    <main style={{ height: '100vh', position: 'relative' }}>
      <MongoliaMap />
      <form
        action="/auth/logout"
        method="post"
        style={{
          position: 'absolute',
          top: 10,
          left: 10,
          display: 'flex',
          gap: 8,
          alignItems: 'center',
          padding: '6px 10px',
          background: 'rgba(255,255,255,0.92)',
          borderRadius: 6,
          boxShadow: '0 1px 4px rgba(0,0,0,0.2)',
          font: '13px system-ui, sans-serif',
        }}
      >
        <span>{session.email || session.sub}</span>
        <button type="submit">Гарах</button>
      </form>
    </main>
  );
}
