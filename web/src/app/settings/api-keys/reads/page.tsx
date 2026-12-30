import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ModuleGate } from '@/shell/ModuleGate';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { SettingsNav } from '@/settings/SettingsNav';
import KeyReads from '@/api-keys/KeyReads';

export const generateMetadata = pageTitle(t('Уншилтын бүртгэл'));
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const NAV = '/settings/api-keys';
const PATH = `${NAV}/reads`;

export default async function KeyReadsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${PATH}`);

  const key = (await searchParams).key;
  return (
    <div className="app">
      <TopBar current={NAV} email={session.email || session.sub} />
      <main className="app__body settings">
        <SettingsNav current={NAV} />
        <div className="settings__main">
          <ModuleGate module="integration">
            <KeyReads initialKey={typeof key === 'string' && UUID.test(key) ? key : ''} />
          </ModuleGate>
        </div>
      </main>
    </div>
  );
}
