import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import DriversView from '@/drivers/DriversView';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';

export const generateMetadata = pageTitle(t('Жолооч'));
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Эрхийг (`drivers.view`) API шалгана.
export default async function DriversPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/drivers');

  const { driver } = await searchParams;
  const open = typeof driver === 'string' && /^[0-9a-f-]{36}$/i.test(driver) ? driver : null;

  return (
    <div className="app">
      <TopBar current="/drivers" email={session.email || session.sub} />
      <main className="app__body">
        <DriversView initialDriver={open} />
      </main>
    </div>
  );
}
