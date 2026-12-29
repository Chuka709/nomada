import type { Metadata } from 'next';
import { AnnouncementsView } from '@/announcements/AnnouncementsView';
import { requireSession } from '@/server/require-session';
import { Shell } from '@/shell/Shell';

export const metadata: Metadata = { title: 'Зарлал ба шинэчлэл' };
export const dynamic = 'force-dynamic';

export default async function Page() {
  const { email } = await requireSession('/announcements');
  return (
    <Shell current="/announcements" email={email} need="announcements.manage">
      <AnnouncementsView />
    </Shell>
  );
}
