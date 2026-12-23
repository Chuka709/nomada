import type { Metadata } from 'next';
import { PricesView } from '@/billing/PricesView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Үнэ' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/prices');
  return (
    <Shell current="/prices" email={email} need="billing.view">
      <PricesView />
    </Shell>
  );
}
