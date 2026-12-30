import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import OrdersView from '@/orders/OrdersView';
import { ModuleGate } from '@/shell/ModuleGate';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';

export const generateMetadata = pageTitle(t('Захиалга'));
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Эрхийг (`orders.manage`) API шалгана.
export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/orders');

  const { order } = await searchParams;
  const open = typeof order === 'string' && /^[0-9a-f-]{36}$/i.test(order) ? order : null;

  return (
    <div className="app">
      <TopBar current="/orders" email={session.email || session.sub} />
      <main className="app__body">
        <ModuleGate module="delivery">
          <OrdersView initialOrder={open} />
        </ModuleGate>
      </main>
    </div>
  );
}
