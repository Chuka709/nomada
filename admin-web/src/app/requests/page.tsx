import type { Metadata } from 'next';
import { RequestsView } from '@/billing/RequestsView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Модулийн хүсэлт' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/requests');
  return (
    <Shell current="/requests" email={email} need="billing.view">
      <RequestsView />
    </Shell>
  );
}
