import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import DataExportSettings from '@/data-exports/DataExportSettings';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { SettingsNav } from '@/settings/SettingsNav';
import { TopBar } from '@/shell/TopBar';

export const metadata: Metadata = { title: 'Өгөгдлөө татах — Nomada' };
export const dynamic = 'force-dynamic';

const PATH = '/settings/export';

export default async function DataExportPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${PATH}`);

  return (
    <div className="app">
      <TopBar current={PATH} email={session.email || session.sub} />
      <main className="app__body settings">
        <SettingsNav current={PATH} />
        <div className="settings__main">
          <DataExportSettings />
        </div>
      </main>
    </div>
  );
}
