import type { Metadata } from 'next';
import { InvoicesView } from '@/billing/InvoicesView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Нэхэмжлэл' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/invoices');
  return (
    <Shell current="/invoices" email={email} need="billing.view">
      <InvoicesView />
    </Shell>
  );
}
