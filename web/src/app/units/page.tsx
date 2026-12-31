import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { STATUS_FILTERS } from '@/units/units-list';
import UnitsTable from '@/units/UnitsTable';

export const generateMetadata = pageTitle(t('Машинууд'));
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Жагсаалт өөрөө client компонент (BFF proxy-гоор ачаална).
export default async function UnitsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // `?status=offline` — «Өнөөдөр» хуудасны тооноос: тэр төлөвөөр шүүж нээнэ.
  const { status } = await searchParams;
  const initial = STATUS_FILTERS.find((s) => s === status);
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${encodeURIComponent(initial ? `/units?status=${initial}` : '/units')}`);

  return (
    <div className="app">
      <TopBar current="/units" email={session.email || session.sub} />
      <main className="app__body">
        <UnitsTable initialStatus={initial ?? 'all'} />
      </main>
    </div>
  );
}
