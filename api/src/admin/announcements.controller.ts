import {
  BadRequestException, Body, ConflictException, Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Param, Post, Put,
} from '@nestjs/common';
import { z } from 'zod';
import { type AnnouncementView, KINDS } from '../announcements/announcements.controller';
import { PlatformDbService } from '../db/platform-db.service';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';

// Системийн зарлал, шинэчлэлийн мэдээ (M09): platform.*announcement* функцээр, өөрчлөлт бүр аудиттай.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LIST_SQL = `SELECT id::text, kind, title, body, publish_at, work_from, until, state, readers::int AS readers, updated_at, updated_by
   FROM platform.announcements($1, $2::uuid)`;

const when = z.iso.datetime({ offset: true, error: 'Хугацаа буруу' });
const SaveBody = z
  .strictObject({
    kind: z.enum(KINDS, { error: `kind: ${KINDS.join(', ')}` }),
    title: z
      .string({ error: 'title: гарчиг алга' })
      .transform((v) => v.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim())
      .pipe(z.string().min(3, { error: 'Гарчиг 3-аас дээш тэмдэгттэй байна' }).max(120, { error: 'Гарчиг 120 тэмдэгтээс ихгүй байна' })),
    body: z
      .string({ error: 'body: бичвэр алга' })
      .trim()
      .min(1, { error: 'Мэдээгээ бичнэ үү' })
      .max(5000, { error: '5000 тэмдэгтээс ихгүй бичнэ үү' }),
    work_from: when.nullable(),
    until: when.nullable(),
  })
  .refine((b) => (b.kind === 'release') === (b.until === null), { error: 'until: зарлал, засварт заавал, шинэчлэлд байхгүй' })
  .refine((b) => (b.kind === 'maintenance') === (b.work_from !== null), { error: 'work_from: зөвхөн засварт, заавал' })
  .refine((b) => !b.work_from || !b.until || Date.parse(b.until) > Date.parse(b.work_from), { error: 'Дуусах цаг эхлэхээс хойш байна' });
const PublishBody = z.strictObject({ at: when.nullable() });

export interface AdminAnnouncement extends Omit<AnnouncementView, 'published_at' | 'unread'> {
  publish_at: Date | null;
  state: 'draft' | 'scheduled' | 'live' | 'ended';
  /** Уншсан хэрэглэгчийн тоо. */
  readers: number;
  updated_at: Date;
  updated_by: string;
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
function dbError(err: unknown): unknown {
  switch ((err as { code?: unknown }).code) {
    case '42501':
      return new ForbiddenException();
    case 'P0002':
      return new NotFoundException('зарлал олдсонгүй');
    case '23514':
      return new BadRequestException('Дуусах хугацаа нийтлэх цагаас хойш байна');
    case '55000':
      return new ConflictException('Нийтлэгдсэн байна. Эхлээд буцааж авна уу');
    default:
      return err;
  }
}

@Controller('admin/v1/announcements')
export class AdminAnnouncementsController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

  /** Ноорог эхэнд, дараа нь нийтлэх хугацаагаар шинээсээ, 200 хүртэл. */
  @Get()
  @RequireStaff('announcements.manage')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentStaff() staff: StaffPrincipal): Promise<{ items: AdminAnnouncement[] }> {
    return { items: await this.#query<AdminAnnouncement>(LIST_SQL, [staff.staffId, null]) };
  }

  /** Ноорог үүсгэх эсвэл засах: ID-г дуудагч өгдөг тул дахин илгээхэд давхардахгүй. */
  @Put(':id')
  @RequireStaff('announcements.manage')
  async save(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<AdminAnnouncement> {
    const b = parse(SaveBody, body);
    return this.#run(staff, id, 'SELECT platform.save_announcement($1, $2, $3, $4, $5, $6, $7)', [b.kind, b.title, b.body, b.work_from, b.until]);
  }

  /** `at: null` — одоо. */
  @Post(':id/publish')
  @HttpCode(200)
  @RequireStaff('announcements.manage')
  async publish(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<AdminAnnouncement> {
    return this.#run(staff, id, 'SELECT platform.publish_announcement($1, $2, $3)', [parse(PublishBody, body).at]);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequireStaff('announcements.manage')
  async withdraw(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string): Promise<AdminAnnouncement> {
    return this.#run(staff, id, 'SELECT platform.withdraw_announcement($1, $2)', []);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequireStaff('announcements.manage')
  async remove(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string): Promise<void> {
    if (!UUID.test(id)) throw new NotFoundException('зарлал олдсонгүй');
    await this.#query('SELECT platform.delete_announcement($1, $2)', [staff.staffId, id]);
  }

  async #run(staff: StaffPrincipal, id: string, sql: string, values: unknown[]): Promise<AdminAnnouncement> {
    if (!UUID.test(id)) throw new NotFoundException('зарлал олдсонгүй');
    await this.#query(sql, [staff.staffId, id, ...values]);
    const [a] = await this.#query<AdminAnnouncement>(LIST_SQL, [staff.staffId, id]);
    if (!a) throw new NotFoundException('зарлал олдсонгүй');
    return a;
  }

  async #query<T extends object>(sql: string, values: unknown[]): Promise<T[]> {
    try {
      return await this.db.query<T>(sql, values);
    } catch (err) {
      throw dbError(err);
    }
  }
}
