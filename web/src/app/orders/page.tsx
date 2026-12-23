import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import OrdersView from '@/orders/OrdersView';
import { TopBar } from '@/shell/TopBar';
import { serverEnv } from '@/server/env';
import { readSession, SESSION_COOKIE } from '@/server/session';

export const metadata: Metadata = { title: 'Захиалга — Nomada' };
export const dynamic = 'force-dynamic';

// Server Component: нэвтрээгүй бол Keycloak руу. Эрхийг (`orders.manage`) API шалгана.
export default async function OrdersPage() {
  const raw = (await cookies()).get(SESSION_COOKIE)?.value;
  const session = await readSession(serverEnv(), raw);
  if (!session) redirect('/auth/login?to=/orders');

  return (
    <div className="app">
      <TopBar current="/orders" email={session.email || session.sub} />
      <main className="app__body">
        <OrdersView />
      </main>
    </div>
  );
}
