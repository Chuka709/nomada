import type { Metadata } from 'next';
import { FlagsView } from '@/flags/FlagsView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Туршилтын функц' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/flags');
  return (
    <Shell current="/tenants" email={email} need="flags.manage">
      <FlagsView />
    </Shell>
  );
}
