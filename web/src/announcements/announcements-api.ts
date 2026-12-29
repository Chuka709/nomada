// Nomada-гийн зарлал, шинэчлэлийн мэдээ (M09, `/v1/announcements`).
import { z } from 'zod';
import { call, json, parse } from '@/geofences/geofence-api';
import { KINDS } from './announcement-text';

const Head = z.object({
  id: z.string(),
  kind: z.enum(KINDS),
  title: z.string(),
  work_from: z.string().nullable(),
  until: z.string().nullable(),
});
const Announcement = Head.extend({ body: z.string(), published_at: z.string(), unread: z.boolean() });
export type Announcement = z.infer<typeof Announcement>;
const Banner = Head.extend({ ongoing: z.boolean() });
export type Banner = z.infer<typeof Banner>;
const Active = z.object({ unread: z.number(), banners: z.array(Banner) });
export type Active = z.infer<typeof Active>;

export const listAnnouncements = async (fetchFn: typeof fetch = fetch): Promise<Announcement[]> =>
  parse(z.object({ data: z.array(Announcement) }), await call('announcements', {}, fetchFn)).data;
export const getActive = async (fetchFn: typeof fetch = fetch): Promise<Active> =>
  parse(Active, await call('announcements/active', {}, fetchFn));
export async function markAnnouncementsRead(ids: string[], fetchFn: typeof fetch = fetch): Promise<void> {
  await call('announcements/read', json('POST', { ids }), fetchFn);
}
