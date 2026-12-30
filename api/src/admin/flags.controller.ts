import { BadRequestException, Body, Controller, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Param, Put } from '@nestjs/common';
import { z } from 'zod';
import { type FlagDefinition, FLAGS } from '../access/flags';
import { PlatformDbService } from '../db/platform-db.service';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';

// Туршилтын функц (ADR-0029): жагсаалт нь кодоос, төлөв нь platform.flags-аас; өөрчлөлт бүр аудиттай.

interface FlagRow {
  key: string;
  everyone: boolean;
  tenants: { id: string; name: string }[];
}
export interface AdminFlag extends Omit<FlagDefinition, 'removeBy'>, Omit<FlagRow, 'key'> {
  remove_by: string | null;
  /** Арилгах өдөр нь өнгөрсөн (Улаанбаатарын өдрөөр). */
  overdue: boolean;
}

const LIST_SQL = 'SELECT key, everyone, tenants FROM platform.flags($1)';
const SET_SQL = 'SELECT platform.set_flag($1, $2, $3, $4, $5, $6)';
const SetBody = z.strictObject({
  /** `null` — бүгдэд. */
  tenant_id: z.guid({ error: 'tenant_id: байгууллагын ID эсвэл null' }).nullable(),
  enabled: z.boolean({ error: 'enabled: true эсвэл false' }),
  reason: z.string({ error: 'Шалтгаанаа бичнэ үү' }).trim().min(3, { error: 'Шалтгаан 3-аас дээш тэмдэгттэй байна' }).max(1000, { error: 'Шалтгаан 1000 тэмдэгтээс ихгүй байна' }),
});

const today = (now: number): string => new Date(now + 8 * 3_600_000).toISOString().slice(0, 10);

@Controller('admin/v1/flags')
export class AdminFlagsController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

  @Get()
  @RequireStaff('flags.manage')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentStaff() staff: StaffPrincipal): Promise<{ items: AdminFlag[] }> {
    const rows = new Map((await this.#query<FlagRow>(LIST_SQL, [staff.staffId])).map((r) => [r.key, r]));
    const now = today(Date.now());
    return {
      items: (FLAGS as readonly FlagDefinition[]).map(({ removeBy, ...f }) => ({
        ...f,
        remove_by: removeBy,
        overdue: removeBy !== null && removeBy < now,
        everyone: rows.get(f.key)?.everyone ?? false,
        tenants: rows.get(f.key)?.tenants ?? [],
      })),
    };
  }

  @Put(':key')
  @HttpCode(204)
  @RequireStaff('flags.manage')
  async set(@CurrentStaff() staff: StaffPrincipal, @Param('key') key: string, @Body() body: unknown): Promise<void> {
    const flag = FLAGS.find((f) => f.key === key);
    if (!flag) throw new NotFoundException('ийм функц алга');
    const r = SetBody.safeParse(body);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
    await this.#query(SET_SQL, [staff.staffId, flag.key, flag.title, r.data.tenant_id, r.data.enabled, r.data.reason]);
  }

  async #query<T extends object>(sql: string, values: unknown[]): Promise<T[]> {
    try {
      return await this.db.query<T>(sql, values);
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (code === '42501') throw new ForbiddenException();
      if (code === 'P0002') throw new NotFoundException('харилцагч олдсонгүй');
      throw err;
    }
  }
}
