import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { HelpCentre } from '@/help/HelpCentre';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { TopBar } from '@/shell/TopBar';

export const generateMetadata = pageTitle(t('Тусламж'));
export const dynamic = 'force-dynamic';

export default async function HelpPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { from } = await searchParams;
  const env = serverEnv();
  const session = await readSession(env, (await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) redirect('/auth/login?to=/support/help');

  return (
    <div className="app">
      <TopBar current="/support" email={session.email || session.sub} />
      <main className="app__body sup-page">
        <HelpCentre from={typeof from === 'string' ? from : null} statusUrl={env.STATUS_URL ?? null} />
      </main>
    </div>
  );
}
