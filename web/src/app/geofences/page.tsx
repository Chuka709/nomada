import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ModuleGate } from '@/shell/ModuleGate';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import GeofencesView from '@/geofences/GeofencesView';

export const generateMetadata = pageTitle(t('Геозон'));
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Засварлагч өөрөө client компонент (BFF proxy-гоор ачаална).
export default async function GeofencesPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/geofences');

  return (
    <div className="app">
      <TopBar current="/geofences" email={session.email || session.sub} />
      <main className="app__body">
        <ModuleGate module="alerts">
          <GeofencesView />
        </ModuleGate>
      </main>
    </div>
  );
}
