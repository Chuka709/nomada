// Модуль ба үнэ, харилцагчийн тал (M09, ADR-0024 §2–3): юу асаалттай, сард хэдэн төгрөг, асаах/цуцлах хүсэлт.
// Асаах, цуцлахыг зөвхөн манай ажилтан баталж хийнэ (platform.decide_module_request). Үнэ НӨАТ-гүй.
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { type Module, MODULES } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';

export interface Price {
  /** `unit` — машин тутамд, `tenant` — байгууллагад тогтмол. */
  basis: 'unit' | 'tenant';
  amount: number;
}
export interface BillingItem {
  item: 'unit' | Module;
  enabled: boolean;
  /** Цуцлагдсан: энэ өдрөөс (сарын 1) ажиллахгүй. */
  ends_on: string | null;
  /** `null` — үнэ тогтоогоогүй. */
  price: Price | null;
  next_price: (Price & { from: string }) | null;
  /** Энэ сард бодогдох тоо (машин, эсвэл 1). */
  quantity: number;
  request: { id: string; action: 'enable' | 'cancel'; requested_at: string } | null;
  /** Сүүлийн хүсэлт татгалзагдсан бол. */
  rejected: { action: 'enable' | 'cancel'; note: string | null; decided_at: string } | null;
}
export interface BillingOverview {
  /** YYYY-MM, байгууллагын цагаар. */
  month: string;
  currency: 'MNT';
  units: number;
  /** Энэ сарын дүн, НӨАТ-гүй. Аль нэг үнэ тогтоогоогүй бол `null`. */
  total: number | null;
  items: BillingItem[];
}

const ITEMS = ['unit', ...MODULES] as const;
const OVERVIEW_SQL = `WITH m AS (
  SELECT (now() AT TIME ZONE t.timezone)::date AS today, date_trunc('month', now() AT TIME ZONE t.timezone)::date AS month
    FROM tenants t WHERE t.id = $1
)
SELECT i.item, to_char(m.month, 'YYYY-MM') AS month,
       (SELECT count(*)::integer FROM billing_unit_months b WHERE b.tenant_id = $1 AND b.month = m.month) AS units,
       i.item = 'unit' OR (tm.tenant_id IS NOT NULL AND (tm.ends_on IS NULL OR tm.ends_on > m.today)) AS enabled,
       CASE WHEN tm.ends_on > m.today THEN tm.ends_on::text END AS ends_on,
       i.item = 'unit' OR EXISTS (SELECT 1 FROM billing_module_months b
         WHERE b.tenant_id = $1 AND b.month = m.month AND b.module::text = i.item) AS billed,
       p.basis, p.amount::text AS amount, n.effective_from::text AS next_from, n.basis AS next_basis, n.amount::text AS next_amount,
       r.id::text AS request_id, r.action, r.status, r.requested_at, r.decided_at, r.decision_note
  FROM m CROSS JOIN unnest($2::text[]) WITH ORDINALITY i (item, n)
  LEFT JOIN tenant_modules tm ON tm.tenant_id = $1 AND tm.module::text = i.item
  LEFT JOIN LATERAL app.price_on($1, i.item, m.month) p ON true
  LEFT JOIN LATERAL app.next_price($1, i.item, m.month) n ON true
  LEFT JOIN LATERAL (SELECT * FROM module_requests x WHERE x.tenant_id = $1 AND x.module::text = i.item
                      ORDER BY x.requested_at DESC, x.id LIMIT 1) r ON true
 ORDER BY i.n`;

interface Row {
  item: BillingItem['item'];
  month: string;
  units: number;
  enabled: boolean;
  ends_on: string | null;
  billed: boolean;
  basis: Price['basis'] | null;
  amount: string | null;
  next_from: string | null;
  next_basis: Price['basis'] | null;
  next_amount: string | null;
  request_id: string | null;
  action: 'enable' | 'cancel' | null;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn' | null;
  requested_at: Date | null;
  decided_at: Date | null;
  decision_note: string | null;
}

// Үнийг хүний харсантай тулгана: хооронд нь өөрчлөгдсөн бол мөр нэмэгдэхгүй.
const REQUEST_SQL = `INSERT INTO module_requests (tenant_id, module, action, basis, amount, note, requested_by)
SELECT $1, $2, $3, p.basis, p.amount, $4, $5::uuid
  FROM tenants t
  LEFT JOIN LATERAL app.price_on($1, $2, date_trunc('month', now() AT TIME ZONE t.timezone)::date) p ON true
 WHERE t.id = $1 AND ($3 = 'cancel' OR (p.basis = $6 AND p.amount = $7::numeric))
RETURNING id::text`;
const WITHDRAW_SQL = `UPDATE module_requests SET status = 'withdrawn', decided_at = now()
 WHERE tenant_id = $1 AND id = $2::uuid AND status = 'pending' RETURNING id::text`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const note = z.string().trim().min(1).max(1000).optional();
const RequestBody = z.discriminatedUnion('action', [
  // Үнийг буцааж илгээнэ: ямар үнэ зөвшөөрсөн нь тодорхой байна.
  z.strictObject({
    module: z.enum(MODULES),
    action: z.literal('enable'),
    price: z.strictObject({ basis: z.enum(['unit', 'tenant']), amount: z.number().int().min(0).max(999_999_999_999) }),
    note,
  }),
  z.strictObject({ module: z.enum(MODULES), action: z.literal('cancel'), note }),
]);

const canView = (p: Principal): void => {
  if (!p.permissions.includes('billing.manage')) throw new ForbiddenException();
};
/** Төлбөрийн үүрэг хүлээлгэдэг тул байгууллага удирддаг хүн л. */
const canRequest = (p: Principal): void => {
  canView(p);
  if (!p.permissions.includes('users.manage')) throw new ForbiddenException('Модулийг байгууллагын эзэн хүснэ');
};

function toItem(r: Row): BillingItem {
  const price = r.basis && r.amount !== null ? { basis: r.basis, amount: Number(r.amount) } : null;
  return {
    item: r.item,
    enabled: r.enabled,
    ends_on: r.ends_on,
    price,
    next_price:
      r.next_from && r.next_basis && r.next_amount !== null
        ? { from: r.next_from, basis: r.next_basis, amount: Number(r.next_amount) }
        : null,
    quantity: !r.billed ? 0 : price?.basis === 'tenant' ? 1 : r.units,
    request:
      r.status === 'pending' && r.request_id && r.action && r.requested_at
        ? { id: r.request_id, action: r.action, requested_at: r.requested_at.toISOString() }
        : null,
    rejected:
      r.status === 'rejected' && r.action && r.decided_at
        ? { action: r.action, note: r.decision_note, decided_at: r.decided_at.toISOString() }
        : null,
  };
}

@Controller('v1/billing')
export class BillingController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @SupportView()
  @Get('modules')
  @Header('Cache-Control', 'no-store')
  async overview(@CurrentPrincipal() p: Principal): Promise<BillingOverview> {
    canView(p);
    return this.#overview(p);
  }

  @Post('module-requests')
  @HttpCode(201)
  async request(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<BillingOverview> {
    canRequest(p);
    const r = RequestBody.safeParse(body);
    if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.path.join('.') || i.message).join(', '));
    const b = r.data;
    const now = (await this.#overview(p)).items.find((i) => i.item === b.module);
    // Асаалттай, цуцлагдаагүйг асаах; унтарсан эсвэл цуцлагдсаныг цуцлах утгагүй.
    const running = now?.enabled === true && now.ends_on === null;
    if (running === (b.action === 'enable')) {
      throw new ConflictException(running ? 'Модуль аль хэдийн асаалттай' : 'Модуль унтарсан эсвэл цуцлагдсан');
    }
    const price = b.action === 'enable' ? b.price : null;
    try {
      const rows = await this.db.withTenant(p.tenantId, (tx) =>
        tx.query<{ id: string }>(REQUEST_SQL, [
          p.tenantId, b.module, b.action, b.note ?? null, p.userId, price?.basis ?? null, price?.amount ?? null,
        ]),
      );
      if (rows.length === 0) throw new ConflictException('Үнэ өөрчлөгдсөн. Шинэчлээд дахин үзнэ үү');
    } catch (err) {
      if ((err as { code?: unknown }).code === '23505') throw new ConflictException('Энэ модульд хүсэлт аль хэдийн илгээсэн');
      throw err;
    }
    return this.#overview(p);
  }

  /** Хүлээгдэж буй хүсэлтээ буцаах. */
  @Delete('module-requests/:request_id')
  async withdraw(@CurrentPrincipal() p: Principal, @Param('request_id') id: string): Promise<BillingOverview> {
    canRequest(p);
    if (!UUID.test(id)) throw new NotFoundException();
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query(WITHDRAW_SQL, [p.tenantId, id]));
    if (rows.length === 0) throw new NotFoundException('Хүлээгдэж буй хүсэлт олдсонгүй');
    return this.#overview(p);
  }

  async #overview(p: Principal): Promise<BillingOverview> {
    const rows = await this.db.withTenant(p.tenantId, (tx) => tx.query<Row>(OVERVIEW_SQL, [p.tenantId, [...ITEMS]]));
    const first = rows[0];
    if (!first) throw new NotFoundException();
    const items = rows.map(toItem);
    const unpriced = items.some((i) => i.quantity > 0 && !i.price);
    return {
      month: first.month,
      currency: 'MNT',
      units: first.units,
      total: unpriced ? null : items.reduce((sum, i) => sum + i.quantity * (i.price?.amount ?? 0), 0),
      items,
    };
  }
}
