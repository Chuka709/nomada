// Мэдэгдлийн төлөвийн шийдвэр: аппыг нээх бүрд хөтчийн зөвшөөрөл, хадгалсан сонголтоос.
import { z } from 'zod';
import type { PushPermission } from './capabilities';

export const Choice = z.object({
  /** Сүүлд сонголт хийсэн жолооч: нэг утсыг хоёр хүн ээлжилж болно. */
  driver: z.string().nullable(),
  /** Жолооч өөрөө унтраасан. */
  off: z.boolean(),
  /** «Одоо биш»: нүүр дэлгэцэд дахин санал болгохгүй. */
  later: z.boolean(),
});
export type Choice = z.infer<typeof Choice>;
export const NO_CHOICE: Choice = { driver: null, off: false, later: false };

/** Өмнөх жолоочийн «унтраасан», «одоо биш» нь дараагийнх нь сонголт биш. */
export const choiceFor = (saved: Choice, driver: string): Choice =>
  saved.driver === null || saved.driver === driver ? saved : { ...NO_CHOICE, driver: saved.driver };

export type PushStatus = 'hidden' | 'denied' | 'off' | 'on';
export interface Plan {
  status: PushStatus;
  /** Хөтчийн бүртгэлийг сервертэй тааруулна. `fresh` — өмнөх жолоочийн хаягийг хаяж, шинээр авна. */
  join: { fresh: boolean } | null;
}

export function planPush(permission: PushPermission, c: Choice, driver: string): Plan {
  if (permission === 'unsupported') return { status: 'hidden', join: null };
  if (permission === 'denied') return { status: 'denied', join: null };
  if (permission === 'ask' || c.off) return { status: 'off', join: null };
  return { status: c.driver === driver ? 'on' : 'off', join: { fresh: c.driver !== null && c.driver !== driver } };
}
