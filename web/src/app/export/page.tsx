import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import ExportLink from '@/data-exports/ExportLink';

// Нэвтрэлтгүй: эрх нь холбоосын token.
export const generateMetadata = pageTitle(t('Өгөгдлөө татах'));

export default function ExportPage() {
  return <ExportLink />;
}
