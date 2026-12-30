import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { SettingsNav } from '@/settings/SettingsNav';
import UnitTemplates from '@/units/UnitTemplates';

export const generateMetadata = pageTitle(t('Тохиргооны загвар'));
export const dynamic = 'force-dynamic';

const PATH = '/settings/unit-templates';

export default async function UnitTemplatesPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${PATH}`);

  return (
    <div className="app">
      <TopBar current={PATH} email={session.email || session.sub} />
      <main className="app__body settings">
        <SettingsNav current={PATH} />
        <div className="settings__main">
          <UnitTemplates />
        </div>
      </main>
    </div>
  );
}
