import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { mapLink } from '@/units/map-link';
import UnitsMap from '@/units/UnitsMap';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';

export const generateMetadata = pageTitle(t('Газрын зураг'));
// Хэрэглэгч бүрт өөр (session) — build-ийн үед урьдчилан бэлтгэхгүй.
export const dynamic = 'force-dynamic';

// Server Component (docs/14): нэвтрээгүй бол Keycloak руу. Газрын зураг өөрөө client компонент.
export default async function MapPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { unit, view } = await searchParams;
  // `?unit=<id>`: тэр машин дээр төвлөрч, самбарыг нь нээнэ; `&view=track`: өнөөдрийн замыг ч зурна (map-link.ts).
  const initialUnit = typeof unit === 'string' && /^[0-9a-f-]{36}$/i.test(unit) ? unit.toLowerCase() : null;
  const initialTrack = initialUnit !== null && view === 'track';
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) {
    const to = initialUnit ? mapLink(initialUnit, initialTrack ? 'track' : undefined) : '/map';
    redirect(`/auth/login?to=${encodeURIComponent(to)}`);
  }

  return (
    <div className="app">
      <TopBar current="/map" email={session.email || session.sub} />
      <main className="app__body">
        <UnitsMap user={session.email || session.sub} initialUnit={initialUnit} initialTrack={initialTrack} />
      </main>
    </div>
  );
}
