// Сануулгыг хэзээ асуухыг хөтчид санана: төлөв нь зөвхөн Keycloak-д тул хуудас бүрд асуухгүй.
import { z } from 'zod';

const KEY = 'nomada.mfa-reminder';
const HIDE_MS = 30 * 86_400_000;
/** Асаасан, эрхгүй хүн: админ эрх шинээр авсан байж болох тул өдөрт нэг удаа. */
const SETTLED_MS = 86_400_000;
const Saved = z.object({ email: z.string(), until: z.number() });

/** Нэг хөтчид өөр хүн нэвтэрвэл өмнөх хүний сонголт үйлчлэхгүй. */
export function reminderDue(email: string, now = Date.now()): boolean {
  try {
    const s = Saved.safeParse(JSON.parse(window.localStorage.getItem(KEY) ?? 'null'));
    return !s.success || s.data.email !== email || s.data.until <= now;
  } catch {
    // Хадгалах боломжгүй хөтөч: хаасан ч дараагийн хуудсанд буцаж гарах тул огт сануулахгүй.
    return false;
  }
}
function remember(email: string, until: number): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ email, until }));
  } catch {
    // дээрхтэй адил
  }
}
export const hideReminder = (email: string, now = Date.now()): void => {
  remember(email, now + HIDE_MS);
};
export const reminderSettled = (email: string, now = Date.now()): void => {
  remember(email, now + SETTLED_MS);
};
