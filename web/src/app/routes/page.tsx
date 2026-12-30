import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import RoutesView from '@/routes/RoutesView';
import { ModuleGate } from '@/shell/ModuleGate';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';

export const generateMetadata = pageTitle(t('Маршрут'));
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f-]{36}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

// Server Component: нэвтрээгүй бол Keycloak руу. Эрхийг (`orders.manage`) API шалгана.
export default async function RoutesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/routes');
  const q = await searchParams;
  const get = (k: string, ok: RegExp): string | null => {
    const v = q[k];
    return typeof v === 'string' && ok.test(v) ? v : null;
  };

  return (
    <div className="app">
      <TopBar current="/routes" email={session.email || session.sub} />
      <main className="app__body">
        <ModuleGate module="delivery">
          <RoutesView
            initialDate={get('date', DATE)}
            initialRoute={get('route', UUID)}
            initialOrder={get('order', UUID)}
          />
        </ModuleGate>
      </main>
    </div>
  );
}
