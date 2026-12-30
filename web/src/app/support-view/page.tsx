import { pageTitle } from '@/i18n/server';
import { t } from '@/i18n/t';
import SupportViewEntry from '@/support-view/SupportViewEntry';

export const generateMetadata = pageTitle(t('Дэмжлэгийн харах горим'));

export default function Page() {
  return <SupportViewEntry />;
}
