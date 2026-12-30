import type { Metadata } from 'next';
import { SearchView } from '@/devices/SearchView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Төхөөрөмж хайх' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/devices/search');
  return (
    <Shell current="/devices" email={email} need="devices.search">
      <SearchView />
    </Shell>
  );
}
