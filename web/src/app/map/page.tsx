import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import UnitsMap from '@/units/UnitsMap';
import { TopBar } from '@/shell/TopBar';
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
    <div className="app">
      <TopBar current="/map" email={session.email || session.sub} />
      <main className="app__body">
        <UnitsMap />
      </main>
    </div>
  );
}
