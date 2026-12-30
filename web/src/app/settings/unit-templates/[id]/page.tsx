import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import ApplyTemplate from '@/units/ApplyTemplate';

export const generateMetadata = pageTitle(t('Загвар хэрэглэх'));
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Хуудас өөрөө client компонент; эрхийг API шалгана (403/404).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export default async function ApplyTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=/settings/unit-templates/${id}`);

  return (
    <div className="app">
      <TopBar current="/settings/unit-templates" email={session.email || session.sub} />
      <main className="app__body">
        <ApplyTemplate templateId={id} />
      </main>
    </div>
  );
}
