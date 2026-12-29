import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { NewsList } from '@/announcements/NewsList';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { TopBar } from '@/shell/TopBar';
import { SupportTabs } from '@/support/SupportTabs';

export const metadata: Metadata = { title: 'Шинэ мэдээ — Nomada' };
export const dynamic = 'force-dynamic';

export default async function NewsPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const env = serverEnv();
  const session = await readSession(env, raw);
  if (!session) redirect('/auth/login?to=/support/news');

  return (
    <div className="app">
      <TopBar current="/support" email={session.email || session.sub} />
      <main className="app__body sup-page">
        <div className="sup">
          <SupportTabs current="news" statusUrl={env.STATUS_URL ?? null} />
          <header className="sup__head">
            <div>
              <h1>Шинэ мэдээ</h1>
              <p className="nm-muted">Nomada-д нэмэгдсэн зүйл, төлөвлөсөн засвар, зарлал.</p>
            </div>
          </header>
          <NewsList />
        </div>
      </main>
    </div>
  );
}
