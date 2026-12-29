import type { Metadata } from 'next';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';
import { TicketsView } from '@/support/TicketsView';

export const metadata: Metadata = { title: 'Дэмжлэгийн хүсэлт' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/support');
  return (
    <Shell current="/support" email={email} need="support_tickets.manage">
      <TicketsView />
    </Shell>
  );
}
