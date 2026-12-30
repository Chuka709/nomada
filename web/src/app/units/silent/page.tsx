import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import SilentUnits from '@/units/SilentUnits';

export const generateMetadata = pageTitle(t('Мэдээлэл ирээгүй машин'));
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Жагсаалт өөрөө client компонент (BFF proxy-гоор ачаална).
export default async function SilentUnitsPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/units/silent');

  return (
    <div className="app">
      <TopBar current="/units" email={session.email || session.sub} />
      <main className="app__body">
        <SilentUnits />
      </main>
    </div>
  );
}
