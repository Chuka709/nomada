import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import AlertCentre from '@/alerts/AlertCentre';
import { ModuleGate } from '@/shell/ModuleGate';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';

export const generateMetadata = pageTitle(t('Анхааруулга'));
export const dynamic = 'force-dynamic';

export default async function AlertsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, mine } = await searchParams;
  // `?id=<id>` — дэлгэцийн цонхноос: тэр анхааруулгыг нээнэ.
  const selected = typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id.toLowerCase() : null;
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session)
    redirect(
      `/auth/login?to=${encodeURIComponent(selected ? `/alerts?id=${selected}` : mine === '1' ? '/alerts?mine=1' : '/alerts')}`,
    );

  return (
    <div className="app">
      <TopBar current="/alerts" email={session.email || session.sub} />
      <main className="app__body">
        <ModuleGate module="alerts">
          <AlertCentre selected={selected} mine={mine === '1'} />
        </ModuleGate>
      </main>
    </div>
  );
}
