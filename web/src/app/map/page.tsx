import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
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
  const unit = (await searchParams).unit;
  // `?unit=<id>` — машинуудын жагсаалтаас «Явсан зам»: тэр машиныг сонгосон байдлаар нээнэ.
  const initialUnit = typeof unit === 'string' && /^[0-9a-f-]{36}$/i.test(unit) ? unit.toLowerCase() : null;
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${encodeURIComponent(initialUnit ? `/map?unit=${initialUnit}` : '/map')}`);

  return (
    <div className="app">
      <TopBar current="/map" email={session.email || session.sub} />
      <main className="app__body">
        <UnitsMap user={session.email || session.sub} initialUnit={initialUnit} />
      </main>
    </div>
  );
}
