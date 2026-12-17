import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import UnitForm from '@/units/UnitForm';

export const metadata: Metadata = { title: 'Машин бүртгэх — Nomada' };
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Маягт өөрөө client компонент; эрхийг API шалгана (403).
export default async function NewUnitPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/units/new');

  return (
    <div className="app">
      <TopBar current="/units" email={session.email || session.sub} />
      <main className="app__body">
        <UnitForm unitId={null} />
      </main>
    </div>
  );
}
