import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { TopBar } from '@/shell/TopBar';
import { TicketList } from '@/support/TicketList';

export const metadata: Metadata = { title: 'Дэмжлэг — Nomada' };
export const dynamic = 'force-dynamic';

export default async function SupportPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const env = serverEnv();
  const session = await readSession(env, raw);
  if (!session) redirect('/auth/login?to=/support');

  return (
    <div className="app">
      <TopBar current="/support" email={session.email || session.sub} />
      <main className="app__body sup-page">
        <TicketList statusUrl={env.STATUS_URL ?? null} />
      </main>
    </div>
  );
}
