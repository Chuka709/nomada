// Харилцагчийн нэхэмжлэл (M09, ADR-0024 §4–5): зөвхөн гарсан нь (RLS), зөвхөн унших. Төлбөр хоцорч блоклогдсон (soft_blocked)
// үед ч нээлттэй: юуг төлөхөө харна. Гэрээ дууссан (suspended) бол хаалттай.
import {
  BadRequestException,
  Controller,
  ForbiddenException,
  Get,
  Header,
  Inject,
  NotFoundException,
  Param,
  Query,
  StreamableFile,
} from '@nestjs/common';
import { z } from 'zod';
import { AllowInactiveTenant, CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { disposition, FILE_FORMATS, FILE_TYPE, fileName, InvoiceDoc, invoiceFile, type InvoiceUnitRow } from './invoice-files';

export type InvoiceState = 'open' | 'overdue' | 'paid' | 'correction';
export interface InvoiceItem {
  id: string;
  number: string;
  kind: InvoiceDoc['kind'];
  /** YYYY-MM; гар нэхэмжлэл, залруулгад `null`. */
  month: string | null;
  issued_on: string;
  due_on: string;
  total: number;
  /** Төлөх үлдэгдэл: залруулга, төлсөн дүнг тооцсон. Залруулгад 0. */
  outstanding: number;
  state: InvoiceState;
}
export interface InvoiceList {
  /** Бүх нэхэмжлэлийн төлөх үлдэгдэл, түүнээс хугацаа хэтэрсэн нь. */
  outstanding: number;
  overdue: number;
  items: InvoiceItem[];
  next_cursor: string | null;
}
export interface InvoiceDetail extends InvoiceItem {
  doc: InvoiceDoc;
  corrections: { id: string; number: string; total: number }[];
  payments: { paid_on: string; amount: number; method: 'bank' | 'cash' | 'other' }[];
}

const PAGE = 50;
const ITEM = `i.id::text, i.number, i.kind, to_char(i.month, 'YYYY-MM') AS month, i.issued_on::text, i.due_on::text, i.total::text,
       CASE WHEN i.kind = 'correction' THEN '0' ELSE b.outstanding::text END AS outstanding,
       CASE WHEN i.kind = 'correction' THEN 'correction' WHEN b.outstanding <= 0 THEN 'paid'
            WHEN i.due_on < app.invoice_today() THEN 'overdue' ELSE 'open' END AS state
  FROM invoices i CROSS JOIN LATERAL app.invoice_balance(i.tenant_id, i.id) b`;
const LIST_SQL = `SELECT ${ITEM} WHERE i.tenant_id = $1
   AND ($2::uuid IS NULL OR (i.issued_at, i.id) < (SELECT c.issued_at, c.id FROM invoices c WHERE c.tenant_id = $1 AND c.id = $2::uuid))
 ORDER BY i.issued_at DESC, i.id DESC LIMIT ${String(PAGE + 1)}`;
const SUM_SQL = `SELECT coalesce(sum(b.outstanding), 0)::text AS outstanding,
       coalesce(sum(b.outstanding) FILTER (WHERE i.due_on < app.invoice_today()), 0)::text AS overdue
  FROM invoices i CROSS JOIN LATERAL app.invoice_balance(i.tenant_id, i.id) b
 WHERE i.tenant_id = $1 AND i.kind <> 'correction' AND b.outstanding > 0`;
const ONE_SQL = `SELECT ${ITEM} WHERE i.tenant_id = $1 AND i.id = $2::uuid`;
const DOC_SQL = 'SELECT app.invoice_doc($1, $2::uuid) AS doc';
const UNITS_SQL = 'SELECT month, unit_id::text, unit_name, plate_number, item, amount::text FROM app.invoice_units($1, $2::uuid)';
const FIXES_SQL = `SELECT id::text, number, total::text FROM invoices WHERE tenant_id = $1 AND corrects_id = $2::uuid ORDER BY issued_at`;
const PAID_SQL = `SELECT paid_on::text, amount::text, method FROM invoice_payments
 WHERE tenant_id = $1 AND invoice_id = $2::uuid AND voided_at IS NULL ORDER BY paid_on, created_at`;

const ListQuery = z.object({ cursor: z.uuid().optional() });
const FileQuery = z.object({ format: z.enum(FILE_FORMATS).default('pdf') });
type Row = Omit<InvoiceItem, 'total' | 'outstanding'> & { total: string; outstanding: string };
const toItem = (r: Row): InvoiceItem => ({ ...r, total: Number(r.total), outstanding: Number(r.outstanding) });

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.path.join('.') || i.message).join(', '));
  return r.data;
}
function allow(p: Principal): void {
  if (p.tenantStatus === 'suspended') {
    throw new ForbiddenException({ statusCode: 403, error: 'Forbidden', code: 'tenant_suspended', message: 'харилцагчийн эрх түдгэлзсэн' });
  }
  if (!p.permissions.includes('billing.manage')) throw new ForbiddenException();
}
const uuid = (raw: string): string => {
  if (!z.uuid().safeParse(raw).success) throw new NotFoundException();
  return raw;
};

@Controller('v1/billing/invoices')
@AllowInactiveTenant()
export class InvoicesController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<InvoiceList> {
    allow(p);
    const q = parse(ListQuery, query);
    return this.db.withTenant(p.tenantId, async (tx) => {
      const rows = await tx.query<Row>(LIST_SQL, [p.tenantId, q.cursor ?? null]);
      const [sum] = await tx.query<{ outstanding: string; overdue: string }>(SUM_SQL, [p.tenantId]);
      const items = rows.slice(0, PAGE).map(toItem);
      return {
        outstanding: Number(sum?.outstanding ?? 0),
        overdue: Number(sum?.overdue ?? 0),
        items,
        next_cursor: rows.length > PAGE ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }

  @Get(':invoice_id')
  @Header('Cache-Control', 'no-store')
  async one(@CurrentPrincipal() p: Principal, @Param('invoice_id') raw: string): Promise<InvoiceDetail> {
    allow(p);
    const args = [p.tenantId, uuid(raw)];
    return this.db.withTenant(p.tenantId, async (tx) => {
      const [row] = await tx.query<Row>(ONE_SQL, args);
      if (!row) throw new NotFoundException();
      const [doc] = await tx.query<{ doc: unknown }>(DOC_SQL, args);
      const fixes = await tx.query<{ id: string; number: string; total: string }>(FIXES_SQL, args);
      const paid = await tx.query<{ paid_on: string; amount: string; method: 'bank' | 'cash' | 'other' }>(PAID_SQL, args);
      return {
        ...toItem(row),
        doc: InvoiceDoc.parse(doc?.doc),
        corrections: fixes.map((c) => ({ ...c, total: Number(c.total) })),
        payments: paid.map((x) => ({ ...x, amount: Number(x.amount) })),
      };
    });
  }

  @Get(':invoice_id/file')
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async file(@CurrentPrincipal() p: Principal, @Param('invoice_id') raw: string, @Query() query: unknown): Promise<StreamableFile> {
    allow(p);
    const { format } = parse(FileQuery, query);
    const args = [p.tenantId, uuid(raw)];
    const { doc, units } = await this.db.withTenant(p.tenantId, async (tx) => {
      const [row] = await tx.query<{ doc: unknown }>(DOC_SQL, args);
      if (!row?.doc) throw new NotFoundException();
      return { doc: InvoiceDoc.parse(row.doc), units: format === 'xlsx' ? await tx.query<InvoiceUnitRow>(UNITS_SQL, args) : [] };
    });
    // Зурах ажил transaction-ий гадна.
    const body = await invoiceFile(doc, format, units);
    return new StreamableFile(body, { type: FILE_TYPE[format], disposition: disposition(fileName(doc, format)), length: body.length });
  }
}
