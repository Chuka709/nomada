import { describe, expect, it, vi } from 'vitest';
import { blocks, workText } from '@/announcements/announcement-text';
import { getActive, listAnnouncements, markAnnouncementsRead } from '@/announcements/announcements-api';

const TZ = 'Asia/Ulaanbaatar';
const reply = (body: unknown) => vi.fn<typeof fetch>(() => Promise.resolve(Response.json(body)));

describe('зарлал', () => {
  it('засварын цаг: нэг өдөр, хоёр өдөр дамнасан', () => {
    expect(workText('2027-01-04T18:00:00Z', '2027-01-04T20:00:00Z', TZ)).toBe('2027-01-05 02:00–04:00');
    expect(workText('2027-01-04T15:00:00Z', '2027-01-04T17:00:00Z', TZ)).toBe('2027-01-04 23:00 – 2027-01-05 01:00');
  });
  it('бичвэр: догол мөр, жагсаалт; HTML энгийн бичвэр хэвээр', () => {
    expect(blocks('Нэг\nхоёр\r\n\r\n- а\n- б\nгурав\n\n\n<b>x</b>\n-5 хэм')).toEqual([
      { type: 'p', text: 'Нэг\nхоёр' },
      { type: 'ul', items: ['а', 'б'] },
      { type: 'p', text: 'гурав' },
      { type: 'p', text: '<b>x</b>\n-5 хэм' },
    ]);
  });
  it('API: зам, танигдахгүй төрөл алдаа', async () => {
    const f = vi.fn<typeof fetch>(() => Promise.resolve(new Response(null, { status: 204 })));
    await markAnnouncementsRead(['a'], f);
    expect(f.mock.calls[0]?.[0]).toBe('/api/v1/announcements/read');
    expect(await getActive(reply({ unread: 2, banners: [] }))).toEqual({ unread: 2, banners: [] });
    await expect(listAnnouncements(reply({ data: [{ id: 'a', kind: 'x' }] }))).rejects.toThrow();
  });
});
