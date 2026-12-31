import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import Today from '@/today/Today';

export const generateMetadata = pageTitle(t('Өнөөдөр'));
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Хэсэг бүрийн эрхийг API шалгана.
export default async function TodayPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/today');
  const user = session.email || session.sub;

  return (
    <div className="app">
      <TopBar current="/today" email={user} />
      <main className="app__body">
        <Today user={user} />
      </main>
    </div>
  );
}
