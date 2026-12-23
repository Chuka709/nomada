import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { ModuleGate } from '@/shell/ModuleGate';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { SettingsNav } from '@/settings/SettingsNav';
import WebhooksSettings from '@/notifications/WebhooksSettings';

export const metadata: Metadata = { title: 'Webhook — Nomada' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/webhooks';

export default async function WebhooksPage() {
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
            <WebhooksSettings />
          </ModuleGate>
        </div>
      </main>
    </div>
  );
}
