import { Body, Controller, Get, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import { AllowInactiveTenant, CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { parse } from '../drivers/shared';

// OpenAPI `listAnnouncements` … (M09): Nomada-гийн зарлал, засварын мэдээ, шинэчлэл. Бүх хэрэглэгчид адил;
// ноорог, товлосныг RLS нуудаг. Төлбөр хоцорсон, гэрээ зогссон ч нээлттэй.

export const KINDS = ['release', 'notice', 'maintenance'] as const;

const FROM = `FROM app.announcements a JOIN users u ON u.tenant_id = $1 AND u.id = $2::uuid
    LEFT JOIN announcement_reads r ON r.tenant_id = $1 AND r.user_id = $2::uuid AND r.announcement_id = a.id`;
// Дууссан зарлал, хэрэглэгч бүртгүүлэхээс өмнөх болон 60 хоногоос хуучин шинэчлэл «шинэ» биш.
const UNREAD = `(r.read_at IS NULL
    AND coalesce(a.until > now(), a.publish_at > greatest(u.created_at, now() - interval '60 days')))`;
const LIST_SQL = `SELECT a.id::text, a.kind, a.title, a.body, a.publish_at AS published_at, a.work_from, a.until, ${UNREAD} AS unread
   ${FROM} ORDER BY a.publish_at DESC, a.id LIMIT 50`;
const UNREAD_SQL = `SELECT count(*)::int AS n ${FROM} WHERE ${UNREAD}`;
// Засвар эхэлсэн бол уншсан ч харагдана: яагаад ажиллахгүй байгааг хүн бүр мэдэх ёстой.
const BANNERS_SQL = `SELECT a.id::text, a.kind, a.title, a.work_from, a.until, coalesce(a.work_from <= now(), false) AS ongoing
   ${FROM} WHERE a.until > now() AND (r.read_at IS NULL OR a.work_from <= now())
   ORDER BY coalesce(a.work_from <= now(), false) DESC, coalesce(a.work_from, a.until), a.id LIMIT 3`;
const READ_SQL = `INSERT INTO announcement_reads (tenant_id, user_id, announcement_id)
   SELECT $1, $2::uuid, a.id FROM app.announcements a WHERE a.id = ANY ($3::uuid[]) ON CONFLICT DO NOTHING`;

const ReadBody = z.strictObject({
  ids: z.array(z.guid({ error: 'ids: UUID биш' })).min(1, { error: 'ids: хоосон' }).max(50, { error: 'ids: 50 хүртэл' }),
});

export interface AnnouncementView {
  id: string;
  kind: (typeof KINDS)[number];
  title: string;
  body: string;
  published_at: Date;
  work_from: Date | null;
  until: Date | null;
  unread: boolean;
}
export interface Banner extends Pick<AnnouncementView, 'id' | 'kind' | 'title' | 'work_from' | 'until'> {
  /** Засвар явагдаж байна: нуух боломжгүй. */
  ongoing: boolean;
}

@AllowInactiveTenant()
@Controller('v1/announcements')
export class AnnouncementsController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /** Сүүлийн 50, шинээсээ. */
  @SupportView()
  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal): Promise<{ data: AnnouncementView[] }> {
    return { data: await this.db.withTenant(p.tenantId, (tx) => tx.query<AnnouncementView>(LIST_SQL, [p.tenantId, p.userId])) };
  }

  /** Хуудас бүрд: дээд талын зурвас, цэсний тоо. */
  @SupportView()
  @Get('active')
  @Header('Cache-Control', 'no-store')
  async active(@CurrentPrincipal() p: Principal): Promise<{ unread: number; banners: Banner[] }> {
    return this.db.withTenant(p.tenantId, async (tx) => {
      const [n] = await tx.query<{ n: number }>(UNREAD_SQL, [p.tenantId, p.userId]);
      return { unread: n?.n ?? 0, banners: await tx.query<Banner>(BANNERS_SQL, [p.tenantId, p.userId]) };
    });
  }

  @Post('read')
  @HttpCode(204)
  async read(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<void> {
    const { ids } = parse(ReadBody, body);
    await this.db.withTenant(p.tenantId, (tx) => tx.query(READ_SQL, [p.tenantId, p.userId, ids]));
  }
}
