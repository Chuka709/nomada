import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import MultiView from '@/multi/MultiView';
import { parseIds } from '@/multi/multi';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { TopBar } from '@/shell/TopBar';

export const generateMetadata = pageTitle(t('Зэрэг харах'));
export const dynamic = 'force-dynamic';

export default async function MultiViewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { units } = await searchParams;
  const ids = typeof units === 'string' ? parseIds(units).join(',') : '';
  const session = await readSession(serverEnv(), (await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) redirect(`/auth/login?to=${encodeURIComponent(ids ? `/map/multi?units=${ids}` : '/map/multi')}`);
  return (
    <div className="app">
      <TopBar current="/map" email={session.email || session.sub} />
      <main className="app__body">
        <MultiView initial={ids || null} />
      </main>
    </div>
  );
}
