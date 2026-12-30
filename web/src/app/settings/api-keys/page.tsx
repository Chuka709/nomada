import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ModuleGate } from '@/shell/ModuleGate';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { SettingsNav } from '@/settings/SettingsNav';
import ApiKeysSettings from '@/api-keys/ApiKeysSettings';

export const generateMetadata = pageTitle(t('API түлхүүр'));
export const dynamic = 'force-dynamic';

const PATH = '/settings/api-keys';

export default async function ApiKeysPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${PATH}`);

  return (
    <div className="app">
      <TopBar current={PATH} email={session.email || session.sub} />
      <main className="app__body settings">
        <SettingsNav current={PATH} />
        <div className="settings__main">
          <ModuleGate module="integration">
            <ApiKeysSettings />
          </ModuleGate>
        </div>
      </main>
    </div>
  );
}
