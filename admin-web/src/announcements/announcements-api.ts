// Системийн зарлал, шинэчлэлийн мэдээ (`/admin/v1/announcements`).
import { z } from 'zod';
import { call } from '@/lib/api';
import { inputMs, userZone } from '@/ui/zone';
import { type Kind, KINDS } from './announcement-text';

const Announcement = z.object({
  id: z.string(),
  kind: z.enum(KINDS),
  title: z.string(),
  body: z.string(),
  publish_at: z.string().nullable(),
  work_from: z.string().nullable(),
  until: z.string().nullable(),
  state: z.enum(['draft', 'scheduled', 'live', 'ended']),
  readers: z.number(),
  updated_at: z.string(),
  updated_by: z.string(),
});
export type Announcement = z.infer<typeof Announcement>;
export interface Content {
  kind: Kind;
  title: string;
  body: string;
  work_from: string | null;
  until: string | null;
}

export const listAnnouncements = async (): Promise<Announcement[]> =>
  (await call(z.object({ items: z.array(Announcement) }), 'announcements')).items;
export const saveAnnouncement = (id: string, c: Content): Promise<Announcement> =>
  call(Announcement, `announcements/${id}`, { method: 'PUT', body: c });
export const publishAnnouncement = (id: string, at: string | null): Promise<Announcement> =>
  call(Announcement, `announcements/${id}/publish`, { method: 'POST', body: { at } });
export const withdrawAnnouncement = (id: string): Promise<Announcement> =>
  call(Announcement, `announcements/${id}/withdraw`, { method: 'POST', body: {} });
export const deleteAnnouncement = async (id: string): Promise<void> => {
  await call(z.null(), `announcements/${id}`, { method: 'DELETE' });
};

/** Дээд талд гарч байгаа зарлал, эхэлсэн засварыг эрт дуусгаж болно; мэдээний хуудсанд үлдэнэ. */
export const canEnd = (a: Announcement, now: number): boolean =>
  a.state === 'live' && a.until !== null && (a.work_from === null || Date.parse(a.work_from) < now);
export const endAnnouncement = (a: Announcement): Promise<Announcement> =>
  saveAnnouncement(a.id, {
    kind: a.kind,
    title: a.title,
    body: a.body,
    work_from: a.work_from,
    until: new Date().toISOString(),
  });

export interface Form {
  kind: Kind;
  title: string;
  body: string;
  from: string;
  until: string;
}
/** Маягт → API; буруу бол алдааны бичвэр. Талбарын цаг нь энэ компьютерийн бүсээр. */
export function toContent(f: Form, now: number, tz = userZone()): Content | string {
  const [from, until] = [inputMs(f.from, tz), inputMs(f.until, tz)];
  const base = { kind: f.kind, title: f.title, body: f.body };
  if (f.kind === 'release') return { ...base, work_from: null, until: null };
  if (Number.isNaN(until) || (f.kind === 'maintenance' && Number.isNaN(from))) return 'Хугацаагаа бүрэн оруулна уу';
  if (f.kind === 'maintenance' && until <= from) return 'Дуусах цаг эхлэхээс хойш байна';
  if (until <= now) return 'Дуусах хугацаа өнгөрсөн байна';
  return {
    ...base,
    work_from: f.kind === 'maintenance' ? new Date(from).toISOString() : null,
    until: new Date(until).toISOString(),
  };
}
