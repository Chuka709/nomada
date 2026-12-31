import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import MaintenancePage from '@/units/MaintenancePage';

export const generateMetadata = pageTitle(t('Засвар үйлчилгээ'));
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Жагсаалт өөрөө client компонент (BFF proxy-гоор ачаална).
export default async function UnitMaintenancePage({
  searchParams,
}: {
  searchParams: Promise<{ unit?: string | string[] }>;
}) {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  const { unit } = await searchParams;
  const id = typeof unit === 'string' && UUID.test(unit) ? unit : null;
  if (!session) redirect(`/auth/login?to=${encodeURIComponent(`/units/maintenance${id ? `?unit=${id}` : ''}`)}`);

  return (
    <div className="app">
      <TopBar current="/units" email={session.email || session.sub} />
      <main className="app__body">
        <MaintenancePage key={id ?? ''} unitId={id} />
      </main>
    </div>
  );
}
