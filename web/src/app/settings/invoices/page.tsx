import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';
import { SettingsNav } from '@/settings/SettingsNav';
import InvoicesSettings from '@/billing/InvoicesSettings';

export const generateMetadata = pageTitle(t('Нэхэмжлэл'));
export const dynamic = 'force-dynamic';

const PATH = '/settings/invoices';
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export default async function InvoicesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id: raw } = await searchParams;
  const id = typeof raw === 'string' && UUID.test(raw) ? raw : null;
  const session = await readSession(serverEnv(), (await cookies()).get(SESSION_COOKIE)?.value);
  // И-мэйлийн холбоосоор ирсэн хүн нэвтэрсний дараа тэр нэхэмжлэлдээ очно.
  if (!session) redirect(`/auth/login?to=${encodeURIComponent(id ? `${PATH}?id=${id}` : PATH)}`);

  return (
    <div className="app">
      <TopBar current={PATH} email={session.email || session.sub} />
      <main className="app__body settings">
        <SettingsNav current={PATH} />
        <div className="settings__main">
          <InvoicesSettings id={id} />
        </div>
      </main>
    </div>
  );
}
