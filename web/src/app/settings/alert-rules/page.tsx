import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ModuleGate } from '@/shell/ModuleGate';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { SettingsNav } from '@/settings/SettingsNav';
import RulesSettings from '@/alerts/RulesSettings';

export const metadata: Metadata = { title: 'Анхааруулгын дүрэм — Nomada' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/alert-rules';

export default async function AlertRulesPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${PATH}`);

  return (
    <div className="app">
      <TopBar current={PATH} email={session.email || session.sub} />
      <main className="app__body settings">
        <SettingsNav current={PATH} />
        <div className="settings__main">
          <ModuleGate module="alerts">
            <RulesSettings />
          </ModuleGate>
        </div>
      </main>
    </div>
  );
}
