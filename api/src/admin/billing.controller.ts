// Үнэ, гэрээний үнэ, модуль, эзний хүсэлт (M09, ADR-0024 §2–3, §6). Бүгд platform.* функцээр: үүрэг дахин шалгагдана, аудиттай.
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { isModule, type Module, MODULES } from '../access/modules';
import { PlatformDbService } from '../db/platform-db.service';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Item = 'unit' | Module;
type Basis = 'unit' | 'tenant';

const reason = z.string().trim().min(3).max(1000);
const price = {
  basis: z.enum(['unit', 'tenant']),
  amount: z.number().int().min(0).max(999_999_999_999),
  /** Сар: YYYY-MM. Үнэ үргэлж 1-нээс. */
  from: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/),
};
const PriceBody = z.strictObject({ ...price, reason });
const TenantPriceBody = z.union([
  PriceBody,
  // Гэрээний үнийг дуусгаж, жагсаалтын үнэ рүү буцаах.
  z.strictObject({ basis: z.null(), amount: z.null(), from: price.from, reason }),
]);
const ModuleBody = z.strictObject({ enabled: z.boolean(), reason });
const DecideBody = z.strictObject({ approve: z.boolean(), reason });
const RequestsQuery = z.object({
  tenant_id: z.string().regex(UUID).optional(),
  state: z.enum(['pending', 'decided']).default('pending'),
});

export interface AdminPrice {
  item: Item;
  from: string;
  basis: Basis;
  amount: number;
}
export interface AdminTenantItem {
  item: Item;
  enabled: boolean;
  ends_on: string | null;
  price: { basis: Basis; amount: number; contract: boolean } | null;
  next_price: { from: string; basis: Basis; amount: number } | null;
  quantity: number;
}
export interface AdminModuleRequest {
  id: string;
  tenant_id: string;
  tenant_name: string;
  module: Module;
  action: 'enable' | 'cancel';
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  price: { basis: Basis; amount: number } | null;
  current_price: { basis: Basis; amount: number } | null;
  note: string | null;
  requested_by: string | null;
  requested_at: string;
  decided_at: string | null;
  decision_note: string | null;
  units: number;
}

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.path.join('.') || i.message).join(', '));
  return r.data;
}
const item = (raw: string): Item => {
  if (raw === 'unit' || isModule(raw)) return raw;
  throw new NotFoundException('ийм модуль алга');
};
const tenant = (raw: string): string => {
  if (!UUID.test(raw)) throw new NotFoundException('харилцагч олдсонгүй');
  return raw;
};
const money = (basis: Basis | null, amount: string | null): { basis: Basis; amount: number } | null =>
  basis && amount !== null ? { basis, amount: Number(amount) } : null;

/** 22023, 55000-ийн текст нь бидний RAISE: ажилтанд шууд ойлгомжтой. */
function dbError(err: unknown): unknown {
  const e = err as { code?: unknown; message?: unknown };
  const text = typeof e.message === 'string' ? e.message.replace(/^\w+: /, '') : '';
  switch (e.code) {
    case '42501':
      return new ForbiddenException();
    case 'P0002':
      return new NotFoundException(text);
    case '22023':
      return new BadRequestException(text);
    case '23514':
      return new BadRequestException('утга хязгаараас гадуур');
    case '55000':
      return new ConflictException(text);
    default:
      return err;
  }
}

@Controller('admin/v1')
export class AdminBillingController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

  async #query<T extends object>(sql: string, params: readonly unknown[]): Promise<T[]> {
    try {
      return await this.db.query<T>(sql, [...params]);
    } catch (err) {
      throw dbError(err);
    }
  }

  /** Бүх хувилбар: өнгөрсөн, одоогийн, товлосон. Шинэ нь эхэндээ. */
  @Get('prices')
  @RequireStaff('billing.view')
  @Header('Cache-Control', 'no-store')
  async prices(@CurrentStaff() staff: StaffPrincipal): Promise<{ items: AdminPrice[] }> {
    const rows = await this.#query<{ item: Item; from: string; basis: Basis; amount: string }>(
      `SELECT item, to_char(effective_from, 'YYYY-MM') AS "from", basis, amount::text FROM platform.list_prices($1)`,
      [staff.staffId],
    );
    return { items: rows.map((r) => ({ ...r, amount: Number(r.amount) })) };
  }

  @Put('prices/:item')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async setPrice(@CurrentStaff() staff: StaffPrincipal, @Param('item') raw: string, @Body() body: unknown): Promise<void> {
    const it = item(raw);
    const b = parse(PriceBody, body);
    await this.#query('SELECT platform.set_price($1, $2, $3, $4::numeric, $5::date, $6)', [
      staff.staffId, it, b.basis, b.amount, `${b.from}-01`, b.reason,
    ]);
  }

  /** Харилцагчийн машин, модулиуд: төлөв, үйлчилж буй үнэ, энэ сарын тоо. */
  @Get('tenants/:tenant_id/modules')
  @RequireStaff('billing.view')
  @Header('Cache-Control', 'no-store')
  async modules(@CurrentStaff() staff: StaffPrincipal, @Param('tenant_id') id: string): Promise<{ items: AdminTenantItem[] }> {
    const rows = await this.#query<{
      item: Item; enabled: boolean; ends_on: string | null; basis: Basis | null; amount: string | null; contract: boolean;
      next_from: string | null; next_basis: Basis | null; next_amount: string | null; quantity: number;
    }>(
      `SELECT item, enabled, ends_on::text, basis, amount::text, contract, to_char(next_from, 'YYYY-MM') AS next_from, next_basis,
              next_amount::text, quantity FROM platform.tenant_modules($1, $2)`,
      [staff.staffId, tenant(id)],
    );
    return {
      items: rows.map((r) => {
        const now = money(r.basis, r.amount);
        const next = money(r.next_basis, r.next_amount);
        return {
          item: r.item,
          enabled: r.enabled,
          ends_on: r.ends_on,
          price: now && { ...now, contract: r.contract },
          next_price: next && r.next_from ? { from: r.next_from, ...next } : null,
          quantity: r.quantity,
        };
      }),
    };
  }

  @Put('tenants/:tenant_id/modules/:module')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async setModule(
    @CurrentStaff() staff: StaffPrincipal, @Param('tenant_id') id: string, @Param('module') raw: string, @Body() body: unknown,
  ): Promise<void> {
    if (!(MODULES as readonly string[]).includes(raw)) throw new NotFoundException('ийм модуль алга');
    const b = parse(ModuleBody, body);
    await this.#query('SELECT platform.set_module($1, $2, $3, $4, $5)', [staff.staffId, tenant(id), raw, b.enabled, b.reason]);
  }

  @Put('tenants/:tenant_id/prices/:item')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async setTenantPrice(
    @CurrentStaff() staff: StaffPrincipal, @Param('tenant_id') id: string, @Param('item') raw: string, @Body() body: unknown,
  ): Promise<void> {
    const it = item(raw);
    const b = parse(TenantPriceBody, body);
    await this.#query('SELECT platform.set_tenant_price($1, $2, $3, $4, $5::numeric, $6::date, $7)', [
      staff.staffId, tenant(id), it, b.basis, b.amount, `${b.from}-01`, b.reason,
    ]);
  }

  /** `pending` — хуучин нь эхэндээ (дараалал); `decided` — шинэ нь эхэндээ. */
  @Get('module-requests')
  @RequireStaff('billing.view')
  @Header('Cache-Control', 'no-store')
  async requests(@CurrentStaff() staff: StaffPrincipal, @Query() query: unknown): Promise<{ items: AdminModuleRequest[] }> {
    const q = parse(RequestsQuery, query);
    const rows = await this.#query<
      Omit<AdminModuleRequest, 'price' | 'current_price' | 'requested_at' | 'decided_at'> & {
        basis: Basis | null; amount: string | null; current_basis: Basis | null; current_amount: string | null;
        requested_at: Date; decided_at: Date | null;
      }
    >(
      `SELECT id::text, tenant_id::text, tenant_name, module, action, status, basis, amount::text, note, requested_by, requested_at,
              decided_at, decision_note, units, current_basis, current_amount::text
         FROM platform.list_module_requests($1, $2::uuid, $3, 200)`,
      [staff.staffId, q.tenant_id ?? null, q.state === 'pending'],
    );
    return {
      items: rows.map(({ basis, amount, current_basis, current_amount, ...r }) => ({
        ...r,
        price: money(basis, amount),
        current_price: money(current_basis, current_amount),
        requested_at: r.requested_at.toISOString(),
        decided_at: r.decided_at?.toISOString() ?? null,
      })),
    };
  }

  /** Татгалзвал `reason` харилцагчид харагдана. */
  @Post('module-requests/:id/decision')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async decide(@CurrentStaff() staff: StaffPrincipal, @Param('id') id: string, @Body() body: unknown): Promise<void> {
    if (!UUID.test(id)) throw new NotFoundException('хүсэлт олдсонгүй');
    const b = parse(DecideBody, body);
    await this.#query('SELECT platform.decide_module_request($1, $2, $3, $4)', [staff.staffId, id, b.approve, b.reason]);
  }
}
