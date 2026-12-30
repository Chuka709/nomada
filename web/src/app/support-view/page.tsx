import type { Metadata } from 'next';
import SupportViewEntry from '@/support-view/SupportViewEntry';

export const metadata: Metadata = {
  title: 'Дэмжлэгийн харах горим — Nomada',
  robots: { index: false },
  referrer: 'no-referrer',
};

export default function Page() {
  return <SupportViewEntry />;
}
