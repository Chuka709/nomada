import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import PresenceView from '@/presence/PresenceView';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { TopBar } from '@/shell/TopBar';

export const generateMetadata = pageTitle(t('Энд хэн байсан бэ'));
export const dynamic = 'force-dynamic';

export default async function PresencePage() {
  const session = await readSession(serverEnv(), (await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) redirect(`/auth/login?to=${encodeURIComponent('/map/who')}`);
  return (
    <div className="app">
      <TopBar current="/map" email={session.email || session.sub} />
      <main className="app__body">
        <PresenceView />
      </main>
    </div>
  );
}
