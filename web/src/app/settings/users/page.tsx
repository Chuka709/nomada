import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { SettingsNav } from '@/settings/SettingsNav';
import UsersSettings from '@/users/UsersSettings';

export const generateMetadata = pageTitle(t('Хэрэглэгч'));
export const dynamic = 'force-dynamic';

const PATH = '/settings/users';

export default async function UsersPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${PATH}`);

  return (
    <div className="app">
      <TopBar current={PATH} email={session.email || session.sub} />
      <main className="app__body settings">
        <SettingsNav current={PATH} />
        <div className="settings__main">
          <UsersSettings />
        </div>
      </main>
    </div>
  );
}
