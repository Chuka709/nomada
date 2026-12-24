import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import ImportUnits from '@/units/ImportUnits';

export const metadata: Metadata = { title: 'Файлаас машин оруулах — Nomada' };
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Хуудас өөрөө client компонент; эрхийг API шалгана (403).
export default async function ImportUnitsPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/units/import');

  return (
    <div className="app">
      <TopBar current="/units" email={session.email || session.sub} />
      <main className="app__body">
        <ImportUnits />
      </main>
    </div>
  );
}
