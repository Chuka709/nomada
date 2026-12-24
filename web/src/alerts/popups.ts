// Дэлгэцийн баруун доод цонхны дараалал (UI-гүй, тестлэгдэнэ). Хуудас хооронд шилжихэд алга болохгүйн тулд sessionStorage-д
// хадгална: ноцтой анхааруулга хүн өөрөө хаатал үлдэнэ.
import { z } from 'zod';
import { type Alert, AlertSensor, Severity } from './alerts-api';

const Popup = z.object({
  id: z.string(),
  rule_name: z.string(),
  severity: Severity,
  unit_name: z.string(),
  fired_at: z.iso.datetime(),
  // Хуучин stream-ийн мессеж, өмнө хадгалсан төлөвт байхгүй.
  sensors: z.array(AlertSensor).catch([]),
  message: z.string().nullable().catch(null),
  /** Дэлгэцэнд гарсан цаг, мс. */
  shown_at: z.number(),
});
export type Popup = z.infer<typeof Popup>;
export type Incoming = Omit<Popup, 'shown_at'>;

const State = z.object({
  user: z.string(),
  items: z.array(Popup),
  /** Өмнө харуулсан id-ууд: түлхэлт ба нөхөн асуулт хоёулаа ижил анхааруулгыг өгдөг. */
  seen: z.array(z.string()),
  /** Энэ цагаас хойш мэдэгдсэнийг нөхөж асууна, мс. */
  since: z.number(),
  /** Табын эхэлсэн цаг: түүнээс өмнөхийг цонхоор харуулахгүй (төвд байгаа). */
  start: z.number(),
});
export type PopupState = z.infer<typeof State>;

export const VISIBLE = 3;
export const AUTO_HIDE_MS = 12_000;
const MAX_ITEMS = 50;
const MAX_SEEN = 300;
/** Мэдэгдэх цаг нь төхөөрөмжийнх: сервер, сүлжээний хоцролд нөөц (stream-ийн «хоцорсон» хязгаартай нийцнэ). */
const OVERLAP_MS = 3 * 60_000;
/** Таб удаан унтсан бол бүх хуримтлалыг цонхоор асгахгүй. */
const MAX_CATCH_UP_MS = 10 * 60_000;

export const emptyState = (user: string, now: number): PopupState => ({
  user,
  items: [],
  seen: [],
  since: now,
  start: now,
});

export function restore(raw: string | null, user: string, now: number): PopupState {
  try {
    const r = State.safeParse(JSON.parse(raw ?? 'null'));
    // Нэг табд өөр хүн нэвтэрсэн бол өмнөхийнх нь анхааруулга харагдахгүй.
    if (r.success && r.data.user === user) return r.data;
  } catch {
    // доор
  }
  return emptyState(user, now);
}

export function addPopups(s: PopupState, incoming: readonly Incoming[], now: number): PopupState {
  const seen = new Set(s.seen);
  const fresh = incoming.filter((p) => !seen.has(p.id) && seen.add(p.id));
  if (fresh.length === 0) return s;
  const items = [...fresh.map((p) => ({ ...p, shown_at: now })), ...s.items]
    .sort((a, b) => rank(b) - rank(a) || Date.parse(b.fired_at) - Date.parse(a.fired_at))
    .slice(0, MAX_ITEMS);
  return { ...s, items, seen: [...seen].slice(-MAX_SEEN) };
}
/** Ноцтой нь энгийнд дарагдаж «+N»-д орохгүй. */
const rank = (p: Popup): number => (p.severity === 'critical' ? 1 : 0);

export function hideOld(s: PopupState, now: number): PopupState {
  const items = s.items.filter((p) => p.severity === 'critical' || now - p.shown_at < AUTO_HIDE_MS);
  return items.length === s.items.length ? s : { ...s, items };
}
export const dismiss = (s: PopupState, ids: readonly string[]): PopupState => ({
  ...s,
  items: s.items.filter((p) => !ids.includes(p.id)),
});

/** Нөхөн асуух хүрээний эхлэл (ISO). */
export const catchUpFrom = (s: PopupState, now: number): string =>
  new Date(Math.max(s.since - OVERLAP_MS, s.start, now - MAX_CATCH_UP_MS)).toISOString();

export const fromAlert = (a: Alert): Incoming => ({
  id: a.id,
  rule_name: a.rule_name,
  severity: a.severity,
  unit_name: a.unit.name,
  fired_at: a.fired_at,
  sensors: a.sensors,
  message: a.message,
});

const Publication = z.object({ alert: Popup.omit({ shown_at: true }) });
/** Centrifugo-гийн мессеж (OpenAPI `createRealtimeToken`); хэлбэр буруу бол null. */
export function parsePopup(data: unknown): Incoming | null {
  const r = Publication.safeParse(data);
  return r.success ? r.data.alert : null;
}
