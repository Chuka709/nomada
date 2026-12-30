import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { TopBar } from '@/shell/TopBar';
import { TicketView } from '@/support/TicketView';

export const generateMetadata = pageTitle(t('Дэмжлэг'));
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export default async function TicketPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect(`/auth/login?to=/support/${id}`);

  return (
    <div className="app">
      <TopBar current="/support" email={session.email || session.sub} />
      <main className="app__body sup-page">
        <TicketView id={id} />
      </main>
    </div>
  );
}
