import type { Metadata } from 'next';
import ExportLink from '@/data-exports/ExportLink';

// Нэвтрэлтгүй: эрх нь холбоосын token.
export const metadata: Metadata = {
  title: 'Өгөгдлөө татах — Nomada',
  robots: { index: false },
};

export default function ExportPage() {
  return <ExportLink />;
}
