import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TABLES } from '@/reports/reports-api';
import ReportsView from '@/reports/ReportsView';
import { ModuleGate } from '@/shell/ModuleGate';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';

export const generateMetadata = pageTitle(t('Тайлан'));
export const dynamic = 'force-dynamic';

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, goal: asked } = await searchParams;
  const goal = TABLES.find((k) => k === asked) ?? null;
  const selected = typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id) ? id.toLowerCase() : null;
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session)
    redirect(
      `/auth/login?to=${encodeURIComponent(selected ? `/reports?id=${selected}` : goal ? `/reports?goal=${goal}` : '/reports')}`,
    );

  return (
    <div className="app">
      <TopBar current="/reports" email={session.email || session.sub} />
      <main className="app__body">
        <ModuleGate module="reports">
          <ReportsView selected={selected} goal={goal} />
        </ModuleGate>
      </main>
    </div>
  );
}
