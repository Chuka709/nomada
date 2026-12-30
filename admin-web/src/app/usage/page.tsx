import type { Metadata } from 'next';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';
import { UsageView } from '@/usage/UsageView';

export const metadata: Metadata = { title: 'Хэрэглээ' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/usage');
  return (
    <Shell current="/tenants" email={email} need="tenants.view">
      <UsageView />
    </Shell>
  );
}
