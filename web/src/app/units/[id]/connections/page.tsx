import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import ConnectionsView from '@/connections/ConnectionsView';

export const generateMetadata = pageTitle(t('Холболтын түүх'));
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Хүснэгт client компонент; эрхийг API шалгана (403/404).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export default async function UnitConnectionsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=/units/${id}/connections`);

  return (
    <div className="app">
      <TopBar current="/units" email={session.email || session.sub} />
      <main className="app__body">
        <ConnectionsView unitId={id} />
      </main>
    </div>
  );
}
