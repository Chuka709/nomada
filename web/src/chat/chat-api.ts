// Жолооч нартай бичилцэх (M07, ADR-0022 §6; `/v1/chats`). Эрх `chat.use`. Алдааны хэлбэр геозонтой ижил.
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';

/** Өмнөх хувилбарын API энэ талбаргүй. */
const ChatFile = z.object({ name: z.string(), size: z.number() }).nullable().default(null);
const Message = z.object({
  /** Яриа дотроо 1-ээс алгасалгүй өснө. */
  seq: z.number(),
  id: z.string(),
  sender: z.enum(['driver', 'staff']),
  author: z.string().nullable(),
  body: z.string().nullable(),
  photo: z.boolean(),
  file: ChatFile,
  order: z.object({ id: z.string(), number: z.number() }).nullable(),
  written_at: z.string(),
  received_at: z.string(),
});
export type Message = z.infer<typeof Message>;
const ChatDriver = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  photo_id: z.string().nullable(),
  status: z.enum(['active', 'archived']),
  /** Жолоочийн апп нээлттэй: мессеж хүрнэ. */
  reachable: z.boolean(),
  unit: z.object({ id: z.string(), name: z.string(), plate_number: z.string().nullable() }).nullable(),
});
export type ChatDriver = z.infer<typeof ChatDriver>;
const Chat = z.object({
  driver: ChatDriver,
  last: z.object({
    sender: z.enum(['driver', 'staff']),
    body: z.string().nullable(),
    photo: z.boolean(),
    file: ChatFile,
    at: z.string(),
    seen: z.boolean(),
  }),
  unread: z.number(),
});
export type Chat = z.infer<typeof Chat>;
const ChatPage = z.object({ data: z.array(Chat), next_cursor: z.string().nullable(), timezone: z.string() });
const Read = z.object({ driver: z.number(), staff: z.number() });
export type Read = z.infer<typeof Read>;
const Messages = z.object({
  driver: ChatDriver,
  data: z.array(Message),
  more: z.boolean(),
  read: Read,
  timezone: z.string(),
});
export type Messages = z.infer<typeof Messages>;

const PAGE = 50;
const UPLOAD_TIMEOUT_MS = 60_000;
const one = (driver: string): string => `chats/${encodeURIComponent(driver)}`;

export async function listChats(
  f: { unread: boolean; q: string; after?: string | null },
  fetchFn: typeof fetch = fetch,
): Promise<z.infer<typeof ChatPage>> {
  const q = new URLSearchParams({ limit: String(PAGE) });
  if (f.unread) q.set('unread', 'true');
  if (f.q.trim() !== '') q.set('q', f.q.trim());
  if (f.after) q.set('after', f.after);
  return parse(ChatPage, await call(`chats?${q.toString()}`, {}, fetchFn));
}
export async function countUnread(fetchFn: typeof fetch = fetch): Promise<number> {
  return parse(z.object({ count: z.number() }), await call('chats/unread', {}, fetchFn)).count;
}
/** `before` — түүнээс өмнөх, `after` — түүнээс хойших; аль нь ч үгүй бол сүүлийнх. */
export async function listMessages(
  driver: string,
  range: { before?: number; after?: number } = {},
  fetchFn: typeof fetch = fetch,
): Promise<Messages> {
  const q = new URLSearchParams({ limit: String(range.after === undefined ? PAGE : 100) });
  if (range.before !== undefined) q.set('before', String(range.before));
  if (range.after !== undefined) q.set('after', String(range.after));
  return parse(Messages, await call(`${one(driver)}/messages?${q.toString()}`, {}, fetchFn));
}
export interface Outgoing {
  /** Хөтөч үүсгэнэ: дахин илгээхэд давхардахгүй. */
  id: string;
  body: string | null;
  photo: Blob | null;
  /** Зургаас бусад файл. */
  file: File | null;
  order: { id: string; number: number } | null;
}
export async function sendMessage(driver: string, m: Outgoing, fetchFn: typeof fetch = fetch): Promise<Message> {
  const upload = m.file ?? m.photo;
  if (upload) {
    const q = m.order ? `?order_id=${encodeURIComponent(m.order.id)}` : '';
    const headers = {
      'content-type': upload.type,
      ...(m.file ? { 'x-file-name': encodeURIComponent(m.file.name) } : {}),
    };
    const init = { method: 'PUT', headers, body: upload };
    return parse(
      Message,
      await call(`${one(driver)}/messages/${encodeURIComponent(m.id)}${q}`, init, fetchFn, UPLOAD_TIMEOUT_MS),
    );
  }
  const body = { id: m.id, body: m.body, ...(m.order ? { order_id: m.order.id } : {}) };
  return parse(Message, await call(`${one(driver)}/messages`, json('POST', body), fetchFn));
}
export async function markRead(driver: string, seq: number, fetchFn: typeof fetch = fetch): Promise<void> {
  await call(`${one(driver)}/read`, json('POST', { seq }), fetchFn);
}
export const chatPhotoUrl = (driver: string, message: string): string =>
  `/api/v1/${one(driver)}/messages/${encodeURIComponent(message)}/photo`;
export const chatFileUrl = (driver: string, message: string): string =>
  `/api/v1/${one(driver)}/messages/${encodeURIComponent(message)}/file`;
