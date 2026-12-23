// Нэхэмжлэл, төлбөр (M09, ADR-0024 §4–5): шалгах, гаргах, алгасах, залруулах, төлбөр бүртгэх. Бүгд platform.* функцээр:
// үүрэг дахин шалгагдана, өөрчлөлт бүр шалтгаан, аудиттай.
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  Post,
  Put,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { disposition, FILE_FORMATS, FILE_TYPE, fileName, InvoiceDoc, invoiceFile, type InvoiceUnitRow } from '../billing/invoice-files';
import { PlatformDbService } from '../db/platform-db.service';
import { CurrentStaff, RequireStaff, type StaffPrincipal } from './admin-auth.guard';
import { dbError } from './billing-error';

export const INVOICE_STATES = ['draft', 'open', 'overdue', 'paid', 'skipped'] as const;
export interface AdminInvoice {
  id: string;
  tenant_id: string;
  tenant_name: string;
  kind: InvoiceDoc['kind'];
  status: InvoiceDoc['status'];
  month: string | null;
  number: string | null;
  corrects_number: string | null;
  issued_on: string | null;
  due_on: string | null;
  total: number;
  /** Гарсан, залруулга биш бол. */
  outstanding: number | null;
  overdue: boolean;
}
export interface AdminInvoiceList {
  summary: { drafts: number; draft_total: number; open: number; open_total: number; overdue: number; overdue_total: number };
  items: AdminInvoice[];
  next_cursor: string | null;
}
export interface AdminInvoiceDetail extends InvoiceDoc {
  tenant_id: string;
  tenant_name: string;
  tenant_status: string;
  balance: { corrections: number; paid: number; outstanding: number };
  overdue: boolean;
  /** Үнэ тогтоогоогүй тул ноорогт ороогүй үйлчилгээ. */
  unpriced: string[];
  corrections: { id: string; number: string | null; status: InvoiceDoc['status']; total: number }[];
  payments: {
    id: string; paid_on: string; amount: number; method: string; reference: string | null; staff_name: string; voided: boolean;
  }[];
  mails: { kind: string; state: string; email: string | null; sent_at: string | null; error: string | null }[];
}

const reason = z.string().trim().min(3).max(1000);
const text = (max: number) => z.string().trim().min(1).max(max);
const optional = (max: number) => text(max).nullable();
const day = z.iso.date();
const ReasonBody = z.strictObject({ reason });
const SellerBody = z.strictObject({
  name: text(200), register_no: text(50), address: optional(500), phone: optional(100), email: z.email().max(254).nullable(),
  bank_name: text(100), bank_account: text(50), vat_payer: z.boolean(), reason,
});
const DetailsBody = z.strictObject({ legal_name: text(200), register_no: optional(50), address: optional(500), reason });
/** `corrects` — гарсан нэхэмжлэл рүү залруулга; үгүй бол гар нэхэмжлэл. */
const CreateBody = z.strictObject({ corrects: z.uuid().nullable().default(null), reason });
const LinesBody = z.strictObject({
  lines: z
    .array(
      z
        .strictObject({
          description: text(300),
          quantity: z.number().int().min(-1_000_000).max(1_000_000).refine((n) => n !== 0),
          price: z.number().int().min(-99_999_999_999).max(99_999_999_999),
        })
        .refine((l) => Math.abs(l.quantity * l.price) <= 99_999_999_999, { error: 'дүн хэт их' }),
    )
    .max(100),
  reason,
});
const IssueBody = z.strictObject({ total: z.number().int(), reason });
const SkipBody = z.strictObject({ skip: z.boolean(), reason });
const PaymentBody = z.strictObject({
  paid_on: day,
  amount: z.number().int().min(1).max(99_999_999_999_999),
  method: z.enum(['bank', 'cash', 'other']),
  reference: optional(200),
  reason,
});
const EbarimtBody = z.strictObject({ ebarimt_id: optional(100), reason });
const ListQuery = z.object({
  state: z.enum(INVOICE_STATES).optional(),
  tenant_id: z.uuid().optional(),
  // `created_at`-ийг микросекундээр зөөнө: Date миллисекунд болгож тайрна.
  cursor: z.string().regex(/^[0-9T:.+-]{20,40}_[0-9a-f-]{36}$/).optional(),
});
const FileQuery = z.object({ format: z.enum(FILE_FORMATS).default('pdf') });
const PAGE = 50;

const id = (raw: string): string => {
  if (!z.uuid().safeParse(raw).success) throw new NotFoundException('олдсонгүй');
  return raw;
};
function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.path.join('.') || i.message).join(', '));
  return r.data;
}

@Controller('admin/v1')
export class AdminInvoicesController {
  constructor(@Inject(PlatformDbService) private readonly db: PlatformDbService) {}

  async #query<T extends object>(sql: string, params: readonly unknown[]): Promise<T[]> {
    try {
      return await this.db.query<T>(sql, [...params]);
    } catch (err) {
      throw dbError(err);
    }
  }

  @Get('invoices')
  @RequireStaff('billing.view')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentStaff() staff: StaffPrincipal, @Query() query: unknown): Promise<AdminInvoiceList> {
    const q = parse(ListQuery, query);
    const [at, before] = q.cursor?.split('_') ?? [];
    const rows = await this.#query<Omit<AdminInvoice, 'total' | 'outstanding'> & { total: string; outstanding: string | null; at: string }>(
      `SELECT id::text, tenant_id::text, tenant_name, kind, status, month, number, corrects_number, issued_on::text, due_on::text, total::text,
              outstanding::text, overdue, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"+00"') AS at
         FROM platform.list_invoices($1, $2, $3::uuid, $4::timestamptz, $5::uuid, $6)`,
      [staff.staffId, q.state ?? null, q.tenant_id ?? null, at ?? null, before ?? null, PAGE + 1],
    );
    const [s] = await this.#query<Record<keyof AdminInvoiceList['summary'], string>>('SELECT * FROM platform.invoice_summary($1)', [staff.staffId]);
    const page = rows.slice(0, PAGE);
    const last = page.at(-1);
    return {
      summary: {
        drafts: Number(s?.drafts), draft_total: Number(s?.draft_total), open: Number(s?.open), open_total: Number(s?.open_total),
        overdue: Number(s?.overdue), overdue_total: Number(s?.overdue_total),
      },
      items: page.map((r) => ({
        id: r.id, tenant_id: r.tenant_id, tenant_name: r.tenant_name, kind: r.kind, status: r.status, month: r.month, number: r.number,
        corrects_number: r.corrects_number, issued_on: r.issued_on, due_on: r.due_on, total: Number(r.total),
        outstanding: r.outstanding === null ? null : Number(r.outstanding), overdue: r.overdue,
      })),
      next_cursor: rows.length > PAGE && last ? `${last.at}_${last.id}` : null,
    };
  }

  async #one(staff: StaffPrincipal, raw: string): Promise<AdminInvoiceDetail> {
    const [row] = await this.#query<{ doc: AdminInvoiceDetail }>('SELECT platform.get_invoice($1, $2) AS doc', [staff.staffId, id(raw)]);
    if (!row) throw new NotFoundException('нэхэмжлэл олдсонгүй');
    return row.doc;
  }

  @Get('invoices/:invoice_id')
  @RequireStaff('billing.view')
  @Header('Cache-Control', 'no-store')
  async one(@CurrentStaff() staff: StaffPrincipal, @Param('invoice_id') raw: string): Promise<AdminInvoiceDetail> {
    return this.#one(staff, raw);
  }

  /** Ноорогийг ч татаж шалгаж болно: «НООРОГ» тэмдэгтэй. */
  @Get('invoices/:invoice_id/file')
  @RequireStaff('billing.view')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async file(@CurrentStaff() staff: StaffPrincipal, @Param('invoice_id') raw: string, @Query() query: unknown): Promise<StreamableFile> {
    const { format } = parse(FileQuery, query);
    const doc = InvoiceDoc.parse(await this.#one(staff, raw));
    const units =
      format === 'xlsx'
        ? await this.#query<InvoiceUnitRow>(
            'SELECT month, unit_id::text, unit_name, plate_number, item, amount::text FROM platform.invoice_units($1, $2)', [staff.staffId, doc.id],
          )
        : [];
    const body = await invoiceFile(doc, format, units);
    return new StreamableFile(body, { type: FILE_TYPE[format], disposition: disposition(fileName(doc, format)), length: body.length });
  }

  @Post('tenants/:tenant_id/invoices')
  @HttpCode(201)
  @RequireStaff('billing.manage')
  async create(@CurrentStaff() staff: StaffPrincipal, @Param('tenant_id') raw: string, @Body() body: unknown): Promise<{ id: string }> {
    const b = parse(CreateBody, body);
    const [row] = await this.#query<{ id: string }>('SELECT platform.create_invoice($1, $2, $3, $4)::text AS id', [
      staff.staffId, id(raw), b.corrects, b.reason,
    ]);
    if (!row) throw new NotFoundException();
    return row;
  }

  @Post('invoices/:invoice_id/refresh')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async refresh(@CurrentStaff() staff: StaffPrincipal, @Param('invoice_id') raw: string): Promise<void> {
    await this.#query('SELECT platform.refresh_invoice($1, $2)', [staff.staffId, id(raw)]);
  }

  /** Гараар нэмсэн мөрүүдийг бүхлээр нь солино. */
  @Put('invoices/:invoice_id/lines')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async lines(@CurrentStaff() staff: StaffPrincipal, @Param('invoice_id') raw: string, @Body() body: unknown): Promise<void> {
    const b = parse(LinesBody, body);
    await this.#query('SELECT platform.set_invoice_lines($1, $2, $3::jsonb, $4)', [staff.staffId, id(raw), JSON.stringify(b.lines), b.reason]);
  }

  /** `total` — ажилтны харсан дүн: хооронд нь өөрчлөгдсөн бол 409. */
  @Post('invoices/:invoice_id/issue')
  @HttpCode(200)
  @RequireStaff('billing.manage')
  async issue(@CurrentStaff() staff: StaffPrincipal, @Param('invoice_id') raw: string, @Body() body: unknown): Promise<{ number: string }> {
    const b = parse(IssueBody, body);
    const [row] = await this.#query<{ number: string }>('SELECT platform.issue_invoice($1, $2, $3::numeric, $4) AS number', [
      staff.staffId, id(raw), b.total, b.reason,
    ]);
    if (!row) throw new NotFoundException();
    return row;
  }

  @Post('invoices/:invoice_id/skip')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async skip(@CurrentStaff() staff: StaffPrincipal, @Param('invoice_id') raw: string, @Body() body: unknown): Promise<void> {
    const b = parse(SkipBody, body);
    await this.#query('SELECT platform.skip_invoice($1, $2, $3, $4)', [staff.staffId, id(raw), b.skip, b.reason]);
  }

  @Post('invoices/:invoice_id/payments')
  @HttpCode(201)
  @RequireStaff('billing.manage')
  async pay(@CurrentStaff() staff: StaffPrincipal, @Param('invoice_id') raw: string, @Body() body: unknown): Promise<{ id: string }> {
    const b = parse(PaymentBody, body);
    const [row] = await this.#query<{ id: string }>('SELECT platform.add_payment($1, $2, $3::date, $4::numeric, $5, $6, $7)::text AS id', [
      staff.staffId, id(raw), b.paid_on, b.amount, b.method, b.reference, b.reason,
    ]);
    if (!row) throw new NotFoundException();
    return row;
  }

  @Post('invoice-payments/:payment_id/void')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async voidPayment(@CurrentStaff() staff: StaffPrincipal, @Param('payment_id') raw: string, @Body() body: unknown): Promise<void> {
    await this.#query('SELECT platform.void_payment($1, $2, $3)', [staff.staffId, id(raw), parse(ReasonBody, body).reason]);
  }

  @Put('invoices/:invoice_id/ebarimt')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async ebarimt(@CurrentStaff() staff: StaffPrincipal, @Param('invoice_id') raw: string, @Body() body: unknown): Promise<void> {
    const b = parse(EbarimtBody, body);
    await this.#query('SELECT platform.set_ebarimt($1, $2, $3, $4)', [staff.staffId, id(raw), b.ebarimt_id, b.reason]);
  }

  @Post('invoices/:invoice_id/resend')
  @HttpCode(200)
  @RequireStaff('billing.manage')
  async resend(@CurrentStaff() staff: StaffPrincipal, @Param('invoice_id') raw: string, @Body() body: unknown): Promise<{ recipients: number }> {
    const [row] = await this.#query<{ recipients: number }>('SELECT platform.resend_invoice($1, $2, $3) AS recipients', [
      staff.staffId, id(raw), parse(ReasonBody, body).reason,
    ]);
    return { recipients: row?.recipients ?? 0 };
  }

  /** Нэхэмжлэгч: манай байгууллага. Оруулаагүй бол `null`, нэхэмжлэл гаргах боломжгүй. */
  @Get('billing/seller')
  @RequireStaff('billing.view')
  @Header('Cache-Control', 'no-store')
  async seller(@CurrentStaff() staff: StaffPrincipal): Promise<{ seller: Omit<z.infer<typeof SellerBody>, 'reason'> | null }> {
    const [row] = await this.#query<Omit<z.infer<typeof SellerBody>, 'reason'>>(
      'SELECT name, register_no, address, phone, email, bank_name, bank_account, vat_payer FROM platform.get_seller($1)', [staff.staffId],
    );
    return { seller: row ?? null };
  }

  @Put('billing/seller')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async setSeller(@CurrentStaff() staff: StaffPrincipal, @Body() body: unknown): Promise<void> {
    const b = parse(SellerBody, body);
    await this.#query('SELECT platform.set_seller($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)', [
      staff.staffId, b.name, b.register_no, b.address, b.phone, b.email, b.bank_name, b.bank_account, b.vat_payer, b.reason,
    ]);
  }

  @Get('tenants/:tenant_id/billing-details')
  @RequireStaff('billing.view')
  @Header('Cache-Control', 'no-store')
  async details(
    @CurrentStaff() staff: StaffPrincipal, @Param('tenant_id') raw: string,
  ): Promise<{ details: Omit<z.infer<typeof DetailsBody>, 'reason'> | null }> {
    const [row] = await this.#query<Omit<z.infer<typeof DetailsBody>, 'reason'>>('SELECT * FROM platform.get_billing_details($1, $2)', [
      staff.staffId, id(raw),
    ]);
    return { details: row ?? null };
  }

  @Put('tenants/:tenant_id/billing-details')
  @HttpCode(204)
  @RequireStaff('billing.manage')
  async setDetails(@CurrentStaff() staff: StaffPrincipal, @Param('tenant_id') raw: string, @Body() body: unknown): Promise<void> {
    const b = parse(DetailsBody, body);
    await this.#query('SELECT platform.set_billing_details($1, $2, $3, $4, $5, $6)', [
      staff.staffId, id(raw), b.legal_name, b.register_no, b.address, b.reason,
    ]);
  }
}
