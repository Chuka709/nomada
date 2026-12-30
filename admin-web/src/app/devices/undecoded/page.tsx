import type { Metadata } from 'next';
import { UndecodedView } from '@/devices/UndecodedView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Задраагүй пакет' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/devices/undecoded');
  return (
    <Shell current="/devices" email={email} need="dlq.view">
      <UndecodedView />
    </Shell>
  );
}
