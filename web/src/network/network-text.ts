// Сүлжээний мэдээллийг үгээр (ADR-0036). Төхөөрөмж хэлээгүйг таахгүй.
import { t } from '@/i18n/t';
import { z } from 'zod';

export const Operator = z.object({ code: z.string(), name: z.string().nullable() }).nullable();
export const Generation = z.string().nullable();
export const MessageNetwork = z.object({
  registered: z.boolean().nullable(),
  operator: Operator,
  generation: Generation,
  signal_percent: z.number().nullable(),
});
export type MessageNetwork = z.infer<typeof MessageNetwork>;

/** «Unitel», танигдаагүй бол кодоор «460 01», мэдэгдэхгүй бол null. */
export function operatorName(o: z.infer<typeof Operator>): string | null {
  if (!o) return null;
  return o.name ?? (o.code.length >= 5 ? `${o.code.slice(0, 3)} ${o.code.slice(3)}` : o.code);
}

/** «Unitel · 2G · 80%», «Сүлжээгүй»; юу ч мэдэгдэхгүй бол null. */
export function networkText(n: MessageNetwork): string | null {
  if (n.registered === false) return t('Сүлжээгүй');
  const parts = [
    operatorName(n.operator),
    n.generation?.toUpperCase() ?? null,
    n.signal_percent === null ? null : `${String(n.signal_percent)}%`,
  ].filter((x) => x !== null);
  return parts.length === 0 ? null : parts.join(' · ');
}
