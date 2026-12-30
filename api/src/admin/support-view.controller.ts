import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, Inject, NotFoundException, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { PlatformDbService } from '../db/platform-db.service';
import { newInvite } from '../driver-app/invite';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';
import { ADMIN_ENV, type AdminEnv } from './admin-env';

// Хэрэглэгчээр нэвтэрч харах (ADR-0030): хэрэглэгч сонгох, нэг удаагийн холбоос. Token зөвхөн энэ хариунд байна, санд hash.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CreateBody = z.strictObject({
  user_id: z.string().regex(UUID, { error: 'user_id: хэрэглэгчийн ID' }),
  reason: z.string({ error: 'Шалтгаанаа бичнэ үү' }).trim().min(3, { error: 'Шалтгаан 3-аас дээш тэмдэгттэй байна' }).max(1000, { error: 'Шалтгаан 1000 тэмдэгтээс ихгүй байна' }),
});
const USERS_SQL = 'SELECT id::text, name, email, role FROM platform.support_view_users($1, $2)';
const CREATE_SQL = 'SELECT platform.create_support_view($1, $2, $3, $4, $5) AS expires_at';

export interface SupportViewUser {
  id: string;
  name: string;
  email: string | null;
  role: string;
}

@Controller('admin/v1/tenants/:id')
export class AdminSupportViewController {
  constructor(
    @Inject(PlatformDbService) private readonly db: PlatformDbService,
    @Inject(ADMIN_ENV) private readonly env: AdminEnv,
  ) {}

  /** Идэвхтэй хэрэглэгчид, эзэн эхэндээ. */
  @Get('support-view/users')
  @RequireStaff('support_view.start')
  @Header('Cache-Control', 'no-store')
  async users(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string): Promise<{ items: SupportViewUser[] }> {
    return { items: await this.#query<SupportViewUser>(USERS_SQL, [staff.staffId, tenant(id)]) };
  }

  /** `url` нэг удаа, `expires_at` хүртэл нээгдэнэ. */
  @Post('support-view')
  @RequireStaff('support_view.start')
  @Header('Cache-Control', 'no-store')
  async create(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<{ url: string; expires_at: Date }> {
    const t = tenant(id);
    const r = CreateBody.safeParse(body);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
    const { token, hash } = newInvite(t, 'spl');
    const [row] = await this.#query<{ expires_at: Date }>(CREATE_SQL, [staff.staffId, t, r.data.user_id, r.data.reason, hash]);
    if (!row) throw new Error('create_support_view хоосон');
    return { url: `${this.env.WEB_URL}/support-view#${token}`, expires_at: row.expires_at };
  }

  async #query<T extends object>(sql: string, values: unknown[]): Promise<T[]> {
    try {
      return await this.db.query<T>(sql, values);
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === '42501') throw new ForbiddenException();
      if (code === 'P0002') throw new NotFoundException('Хэрэглэгч олдсонгүй эсвэл идэвхгүй');
      throw err;
    }
  }
}

function tenant(id: string): string {
  if (!UUID.test(id)) throw new NotFoundException('харилцагч олдсонгүй');
  return id;
}
