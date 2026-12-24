import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import DocumentsPage from '@/units/DocumentsPage';

export const metadata: Metadata = { title: 'Баримт бичиг — Nomada' };
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Жагсаалт өөрөө client компонент (BFF proxy-гоор ачаална).
export default async function UnitDocumentsPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/units/documents');

  return (
    <div className="app">
      <TopBar current="/units" email={session.email || session.sub} />
      <main className="app__body">
        <DocumentsPage />
      </main>
    </div>
  );
}
