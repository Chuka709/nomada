import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import SensorEditor from '@/sensors/SensorEditor';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { TopBar } from '@/shell/TopBar';

export const generateMetadata = pageTitle(t('Мэдрэгч'));
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Эрхийг API шалгана (403/404). `new` — шинэ мэдрэгч.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export default async function SensorPage({ params }: { params: Promise<{ id: string; sensorId: string }> }) {
  const { id, sensorId } = await params;
  if (!UUID.test(id) || (sensorId !== 'new' && !UUID.test(sensorId))) notFound();
  const session = await readSession(serverEnv(), (await cookies()).get(SESSION_COOKIE)?.value);
  if (!session) redirect(`/auth/login?to=/units/${id}/sensors/${sensorId}`);
  return (
    <div className="app">
      <TopBar current="/units" email={session.email || session.sub} />
      <main className="app__body">
        <SensorEditor key={sensorId} unitId={id} sensorId={sensorId === 'new' ? null : sensorId} />
      </main>
    </div>
  );
}
