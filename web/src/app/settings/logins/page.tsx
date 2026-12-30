import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { SettingsNav } from '@/settings/SettingsNav';
import LoginHistory from '@/logins/LoginHistory';

export const generateMetadata = pageTitle(t('Нэвтрэлтийн түүх'));
export const dynamic = 'force-dynamic';

const PATH = '/settings/logins';

export default async function LoginsPage({
  searchParams,
}: {
  searchParams: Promise<{ user?: string | string[]; driver?: string | string[] }>;
}) {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${PATH}`);

  const { user, driver } = await searchParams;
  const who = typeof driver === 'string' ? `driver:${driver}` : typeof user === 'string' ? user : '';

  return (
    <div className="app">
      <TopBar current={PATH} email={session.email || session.sub} />
      <main className="app__body settings">
        <SettingsNav current={PATH} />
        <div className="settings__main">
          <LoginHistory who={who} />
        </div>
      </main>
    </div>
  );
}
