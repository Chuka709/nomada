// Дэмжлэгийн хүсэлтийн нэршил (харилцагчийн ба админ вэб).
import { t } from '@/i18n/t';
export const CATEGORIES = ['problem', 'question', 'device', 'billing', 'idea'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {
  problem: t('Алдаа, доголдол'),
  question: t('Асуулт'),
  device: t('Төхөөрөмж, суурилуулалт'),
  billing: t('Төлбөр, гэрээ'),
  idea: t('Санал'),
};
export const TICKET_STATUSES = ['open', 'answered', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const MAX_BODY = 5000;
