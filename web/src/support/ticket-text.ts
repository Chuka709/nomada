// Дэмжлэгийн хүсэлтийн нэршил (харилцагчийн ба админ вэб).
export const CATEGORIES = ['problem', 'question', 'device', 'billing', 'idea'] as const;
export type Category = (typeof CATEGORIES)[number];
export const CATEGORY_LABEL: Record<Category, string> = {
  problem: 'Алдаа, доголдол',
  question: 'Асуулт',
  device: 'Төхөөрөмж, суурилуулалт',
  billing: 'Төлбөр, гэрээ',
  idea: 'Санал',
};
export const TICKET_STATUSES = ['open', 'answered', 'closed'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];
export const MAX_BODY = 5000;
