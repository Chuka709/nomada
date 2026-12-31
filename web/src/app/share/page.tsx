import type { Metadata } from 'next';
import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import SharedView from '@/share/SharedView';

// Нэвтрэлтгүй: эрх нь холбоосын token.
const title = pageTitle(t('Байршил'));
export const generateMetadata = async (): Promise<Metadata> => ({
  ...(await title()),
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
});

export default function SharePage() {
  return <SharedView />;
}
