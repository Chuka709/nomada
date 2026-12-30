import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import CoverageView from '@/network/CoverageView';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';

export const generateMetadata = pageTitle(t('Сүлжээний хамрах хүрээ'));
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Server Component: нэвтрээгүй бол Keycloak руу. `?unit=` — мессежийн хуудаснаас нэг машинаар нээнэ.
export default async function NetworkPage({ searchParams }: { searchParams: Promise<{ unit?: string | string[] }> }) {
  const { unit } = await searchParams;
  const unitId = typeof unit === 'string' && UUID.test(unit) ? unit.toLowerCase() : '';
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=${encodeURIComponent(`/units/network${unitId && `?unit=${unitId}`}`)}`);

  return (
    <div className="app">
      <TopBar current="/units" email={session.email || session.sub} />
      <main className="app__body">
        <CoverageView unitId={unitId} />
      </main>
    </div>
  );
}
