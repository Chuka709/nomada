import { randomUUID } from 'node:crypto';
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
  Patch,
  Post,
  Query,
  Res,
  StreamableFile,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { type DocumentType, sniffDocument } from '../common/image';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { unavailable } from '../storage/http';
import { ObjectStorage } from '../storage/object-storage';

// Машины баримт бичиг (M06): OpenAPI `listUnitDocuments` … `deleteUnitDocumentFile`. Эрх `units.configure`: гэрээ,
// эзэмшигчийн мэдээлэл байж болох тул харах эрхтэй хүнд ч нээхгүй. Машин нь харагдахгүй (бүлэг, архив) бол 404.
// Сунгахад шинээр нэмнэ: ижил төрөл, нэртэй, хожуу дуусах нь байвал хуучин нь `replaced` (20270124000100).
// Файл: объект → бүртгэл; устгах: бүртгэл → объект (place-photos-той ижил).

export const KINDS = ['insurance', 'inspection', 'permit', 'registration', 'other'] as const;
export const MAX_FILES = 10;
export const MAX_UNIT_DOCUMENTS = 200;
/** Байгууллагын нийт хавсралтын хэмжээ. */
export const MAX_TENANT_BYTES = 10 * 1024 ** 3;
/** Дуусахаас хэдэн хоногийн өмнө `expiring` болох: эхний сануулгатай ижил. */
export const EXPIRING_DAYS = 30;

export const documentFileKey = (tenant: string, document: string, file: string): string => `t/${tenant}/documents/${document}/${file}`;

export interface DocumentFile {
  id: string;
  content_type: DocumentType;
  size_bytes: number;
  created_at: string;
}
interface Row {
  id: string;
  unit: { id: string; name: string; plate_number: string | null; type: string; icon: string | null; color: string | null };
  kind: (typeof KINDS)[number];
  title: string | null;
  number: string | null;
  issuer: string | null;
  issued_on: string | null;
  expires_on: string | null;
  note: string | null;
  state: 'valid' | 'expiring' | 'expired' | 'replaced' | 'no_expiry';
  days_left: number | null;
  files: DocumentFile[];
  created_at: Date;
  updated_at: Date;
}
export type UnitDocument = Omit<Row, 'created_at' | 'updated_at'> & { created_at: string; updated_at: string };
const view = (r: Row): UnitDocument => ({ ...r, created_at: r.created_at.toISOString(), updated_at: r.updated_at.toISOString() });

const REPLACED = `EXISTS (SELECT 1 FROM unit_documents n
    WHERE n.tenant_id = d.tenant_id AND n.unit_id = d.unit_id AND n.kind = d.kind
      AND lower(coalesce(n.title, '')) = lower(coalesce(d.title, '')) AND (n.expires_on, n.id) > (d.expires_on, d.id))`;
const VISIBLE = `docs AS (
    SELECT d.*, d.expires_on - t.today AS days_left,
           CASE WHEN d.expires_on IS NULL THEN 'no_expiry' WHEN ${REPLACED} THEN 'replaced' WHEN d.expires_on < t.today THEN 'expired'
                WHEN d.expires_on <= t.today + ${String(EXPIRING_DAYS)} THEN 'expiring' ELSE 'valid' END AS state
      FROM unit_documents d
      JOIN app.visible_unit_ids($2) v ON v.unit_id = d.unit_id
      CROSS JOIN (SELECT (now() AT TIME ZONE timezone)::date AS today FROM tenants WHERE id = $1) t
     WHERE d.tenant_id = $1
  )`;
const COLS = `d.id::text AS id, d.kind, d.title, d.number, d.issuer, d.issued_on::text AS issued_on, d.expires_on::text AS expires_on, d.note,
    d.state, CASE WHEN d.state <> 'replaced' THEN d.days_left END AS days_left, d.created_at, d.updated_at,
    jsonb_build_object('id', u.id, 'name', u.name, 'plate_number', u.plate_number, 'type', u.type, 'icon', u.icon, 'color', u.color) AS unit,
    coalesce((SELECT jsonb_agg(jsonb_build_object('id', f.id, 'content_type', f.content_type, 'size_bytes', f.size_bytes,
                'created_at', to_char(f.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY f.created_at, f.id)
                FROM unit_document_files f WHERE f.tenant_id = d.tenant_id AND f.document_id = d.id), '[]') AS files`;
const FROM = 'FROM docs d JOIN units u ON u.tenant_id = d.tenant_id AND u.id = d.unit_id';
const LIST_SQL = `WITH ${VISIBLE} SELECT ${COLS} ${FROM}
   WHERE ($3::uuid IS NULL OR d.unit_id = $3::uuid)
     AND (CASE WHEN $4::text IS NULL THEN $5::boolean OR d.state <> 'replaced' ELSE d.state = $4 END)
     AND ($6::text IS NULL OR d.kind = $6)
     AND ($7::text IS NULL OR strpos(lower(replace(concat_ws(' ', u.name, u.plate_number, d.number), ' ', '')), $7) > 0)
     AND ($8::date IS NULL OR (coalesce(d.expires_on, 'infinity'::date), d.id) > ($8::date, $9::uuid))
   ORDER BY coalesce(d.expires_on, 'infinity'::date), d.id LIMIT $10`;
const GET_SQL = `WITH ${VISIBLE} SELECT ${COLS} ${FROM} WHERE d.id = $3::uuid`;
const SUMMARY_SQL = `WITH ${VISIBLE} SELECT count(*) FILTER (WHERE state = 'expired')::int AS expired,
         count(*) FILTER (WHERE state = 'expiring')::int AS expiring FROM docs`;

// Машины мөрийг түгжинэ: зэрэг нэмэхэд тооны хязгаар давахгүй.
const LOCK_UNIT_SQL = `SELECT (SELECT count(*)::int FROM unit_documents d WHERE d.tenant_id = u.tenant_id AND d.unit_id = u.id) AS n
    FROM units u JOIN app.visible_unit_ids($2) v ON v.unit_id = u.id WHERE u.tenant_id = $1 AND u.id = $3::uuid FOR NO KEY UPDATE OF u`;
const INSERT_SQL = `INSERT INTO unit_documents (tenant_id, unit_id, kind, title, number, issuer, issued_on, expires_on, note)
  VALUES ($1, $2::uuid, $3, $4, $5, $6, $7::date, $8::date, $9) RETURNING id::text AS id`;
const LOCK_SQL = `SELECT d.kind, d.title, d.number, d.issuer, d.issued_on::text AS issued_on, d.expires_on::text AS expires_on, d.note
    FROM unit_documents d JOIN app.visible_unit_ids($2) v ON v.unit_id = d.unit_id
   WHERE d.tenant_id = $1 AND d.id = $3::uuid FOR UPDATE OF d`;
const UPDATE_SQL = `UPDATE unit_documents SET kind = $3, title = $4, number = $5, issuer = $6, issued_on = $7::date, expires_on = $8::date, note = $9
   WHERE tenant_id = $1 AND id = $2::uuid`;
const DELETE_SQL = 'DELETE FROM unit_documents WHERE tenant_id = $1 AND id = $2::uuid';
const FILE_IDS_SQL = 'SELECT id::text AS id FROM unit_document_files WHERE tenant_id = $1 AND document_id = $2::uuid';
const USAGE_SQL = `SELECT count(*) FILTER (WHERE document_id = $2::uuid)::int AS files, coalesce(sum(size_bytes), 0)::float8 AS bytes
    FROM unit_document_files WHERE tenant_id = $1`;
const ADD_FILE_SQL = `INSERT INTO unit_document_files (id, tenant_id, document_id, content_type, size_bytes)
  VALUES ($3::uuid, $1, $2::uuid, $4, $5) RETURNING id::text AS id, content_type, size_bytes, created_at`;
const GET_FILE_SQL = `SELECT f.content_type FROM unit_document_files f
    JOIN unit_documents d ON d.tenant_id = f.tenant_id AND d.id = f.document_id
    JOIN app.visible_unit_ids($2) v ON v.unit_id = d.unit_id
   WHERE f.tenant_id = $1 AND f.document_id = $3::uuid AND f.id = $4::uuid`;
const DELETE_FILE_SQL = 'DELETE FROM unit_document_files WHERE tenant_id = $1 AND document_id = $2::uuid AND id = $3::uuid RETURNING 1';

const text = (name: string, max: number) =>
  z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() || null : v),
    z.string(`${name}: текст биш`).max(max, `${name}: ${String(max)} тэмдэгтээс урт`).nullable(),
  );
const date = (name: string) =>
  z.iso.date(`${name}: YYYY-MM-DD биш`).refine((d) => d >= '1950-01-01' && d < '2200-01-01', `${name}: 1950–2199 он`).nullable();
const Fields = z.strictObject({
  kind: z.enum(KINDS, 'kind: үл мэдэгдэх төрөл'),
  title: text('title', 100).default(null),
  number: text('number', 100).default(null),
  issuer: text('issuer', 200).default(null),
  issued_on: date('issued_on').default(null),
  expires_on: date('expires_on').default(null),
  note: text('note', 1000).default(null),
});
type Fields = z.infer<typeof Fields>;
const ListQuery = z.object({
  unit_id: z.uuid('unit_id: UUID биш').optional(),
  state: z.enum(['valid', 'expiring', 'expired', 'replaced', 'no_expiry'], 'state: үл мэдэгдэх төлөв').optional(),
  kind: z.enum(KINDS, 'kind: үл мэдэгдэх төрөл').optional(),
  include_replaced: z.enum(['true', 'false'], 'include_replaced: true эсвэл false').default('false'),
  q: z.string().trim().max(100, 'q: 100 тэмдэгтээс урт').optional(),
  after: z.string().max(200, 'after: буруу cursor').optional(),
  limit: z.coerce.number('limit: тоо биш').int('limit: бүхэл тоо биш').min(1, 'limit: 1–200').max(200, 'limit: 1–200').default(50),
});

function parse<T extends z.ZodType>(schema: T, input: unknown): z.infer<T> {
  const r = schema.safeParse(input);
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join('; '));
  return r.data;
}
/** Талбар хоорондын дүрэм: засахад хуучин утгатай нийлүүлсний дараа шалгана. */
function checked(f: Fields): Fields {
  if (f.kind === 'other' && f.title === null) throw new BadRequestException('title: «Бусад» төрөлд нэр шаардлагатай');
  if (f.issued_on !== null && f.expires_on !== null && f.expires_on < f.issued_on) {
    throw new BadRequestException('expires_on: олгосон өдрөөс өмнө байна');
  }
  return f;
}
const values = (f: Fields): unknown[] => [f.kind, f.title, f.number, f.issuer, f.issued_on, f.expires_on, f.note];

const Id = z.uuid();
function id(raw: string): string {
  const r = Id.safeParse(raw);
  if (!r.success) throw new NotFoundException();
  return r.data.toLowerCase();
}
function decode(cursor: string | undefined): { on: string; id: string } | null {
  if (cursor === undefined) return null;
  const [on, last, ...rest] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const ok = rest.length === 0 && (on === 'infinity' || z.iso.date().safeParse(on).success) && Id.safeParse(last).success;
  if (!ok || !on || !last) throw new BadRequestException('after: буруу cursor');
  return { on, id: last };
}
const need = (p: Principal): void => {
  if (!p.permissions.includes('units.configure')) throw new ForbiddenException();
};

@Controller('v1')
export class UnitDocumentsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  /** Эрт дуусах нь эхэндээ, хугацаагүй нь төгсгөлд. */
  @SupportView()
  @Get('unit-documents')
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Query() query: unknown): Promise<{ data: UnitDocument[]; next_cursor: string | null }> {
    need(p);
    const q = parse(ListQuery, query);
    const after = decode(q.after);
    const rows = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<Row>(LIST_SQL, [
        p.tenantId, p.userId, q.unit_id ?? null, q.state ?? null, q.include_replaced === 'true', q.kind ?? null,
        q.q ? q.q.toLowerCase().replaceAll(' ', '') : null, after?.on ?? null, after?.id ?? null, q.limit + 1,
      ]),
    );
    const page = rows.slice(0, q.limit);
    const last = page.at(-1);
    return {
      data: page.map(view),
      next_cursor: rows.length > q.limit && last ? Buffer.from(`${last.expires_on ?? 'infinity'}|${last.id}`, 'utf8').toString('base64url') : null,
    };
  }

  @SupportView()
  @Get('unit-documents/summary')
  @Header('Cache-Control', 'no-store')
  async summary(@CurrentPrincipal() p: Principal): Promise<{ expired: number; expiring: number }> {
    need(p);
    const [r] = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ expired: number; expiring: number }>(SUMMARY_SQL, [p.tenantId, p.userId]),
    );
    return r ?? { expired: 0, expiring: 0 };
  }

  @Post('units/:unit_id/documents')
  @HttpCode(201)
  async create(@CurrentPrincipal() p: Principal, @Param('unit_id') rawUnit: string, @Body() body: unknown): Promise<UnitDocument> {
    need(p);
    const unit = id(rawUnit);
    const f = checked(parse(Fields, body));
    return this.db.withTenant(p.tenantId, async (tx) => {
      const [u] = await tx.query<{ n: number }>(LOCK_UNIT_SQL, [p.tenantId, p.userId, unit]);
      if (!u) throw new NotFoundException();
      if (u.n >= MAX_UNIT_DOCUMENTS) throw new ConflictException(`Нэг машинд ${String(MAX_UNIT_DOCUMENTS)}-аас олон баримт болохгүй`);
      const [made] = await tx.query<{ id: string }>(INSERT_SQL, [p.tenantId, unit, ...values(f)]);
      if (!made) throw new Error('INSERT RETURNING хоосон');
      return this.read(tx, p, made.id);
    });
  }

  @Patch('unit-documents/:document_id')
  async update(@CurrentPrincipal() p: Principal, @Param('document_id') raw: string, @Body() body: unknown): Promise<UnitDocument> {
    need(p);
    const doc = id(raw);
    // Илгээгээгүй талбарыг хөндөхгүй: `default(null)` энд үйлчлэхгүй.
    const sent = new Set(typeof body === 'object' && body !== null ? Object.keys(body) : []);
    const patch = Object.fromEntries(Object.entries(parse(Fields.partial(), body)).filter(([k, v]) => sent.has(k) && v !== undefined));
    return this.db.withTenant(p.tenantId, async (tx) => {
      const [old] = await tx.query<Fields>(LOCK_SQL, [p.tenantId, p.userId, doc]);
      if (!old) throw new NotFoundException();
      await tx.query(UPDATE_SQL, [p.tenantId, doc, ...values(checked({ ...old, ...patch }))]);
      return this.read(tx, p, doc);
    });
  }

  @Delete('unit-documents/:document_id')
  @HttpCode(204)
  async remove(@CurrentPrincipal() p: Principal, @Param('document_id') raw: string): Promise<void> {
    need(p);
    const doc = id(raw);
    const files = await this.db.withTenant(p.tenantId, async (tx) => {
      await this.lock(tx, p, doc);
      const rows = await tx.query<{ id: string }>(FILE_IDS_SQL, [p.tenantId, doc]);
      await tx.query(DELETE_SQL, [p.tenantId, doc]);
      return rows;
    });
    if (files.length > 0) await this.storage.removeQuietly(files.map((f) => documentFileKey(p.tenantId, doc, f.id)));
  }

  @Post('unit-documents/:document_id/files')
  @HttpCode(201)
  async addFile(@CurrentPrincipal() p: Principal, @Param('document_id') raw: string, @Body() body: unknown): Promise<DocumentFile> {
    need(p);
    const doc = id(raw);
    if (!Buffer.isBuffer(body)) throw new UnsupportedMediaTypeException('application/pdf, image/jpeg, image/png эсвэл image/webp илгээнэ');
    const type = sniffDocument(body);
    if (!type) throw new BadRequestException('Файл PDF, JPEG, PNG, WebP биш');
    // Файлыг transaction-ы гадна бичнэ; хязгаарыг өмнө нь ба түгжээтэй дахин шалгана.
    await this.db.withTenant(p.tenantId, (tx) => this.checkRoom(tx, p, doc, body.length));
    const file = randomUUID();
    const key = documentFileKey(p.tenantId, doc, file);
    await this.storage.put(key, body, type).catch(unavailable);
    try {
      return await this.db.withTenant(p.tenantId, async (tx) => {
        await this.checkRoom(tx, p, doc, body.length);
        const [r] = await tx.query<Omit<DocumentFile, 'created_at'> & { created_at: Date }>(ADD_FILE_SQL, [p.tenantId, doc, file, type, body.length]);
        if (!r) throw new Error('INSERT RETURNING хоосон');
        return { ...r, created_at: r.created_at.toISOString() };
      });
    } catch (err) {
      await this.storage.removeQuietly([key]);
      throw err;
    }
  }

  @Get('unit-documents/:document_id/files/:file_id')
  // Файл өөрчлөгддөггүй (шинэ файл — шинэ id); хувийн кэш л.
  @Header('Cache-Control', 'private, max-age=3600')
  @Header('X-Content-Type-Options', 'nosniff')
  @Header('Content-Security-Policy', "default-src 'none'; sandbox")
  async getFile(
    @CurrentPrincipal() p: Principal,
    @Param('document_id') rawDoc: string,
    @Param('file_id') rawFile: string,
    @Res({ passthrough: true }) res: { header(name: string, value: string): unknown },
  ): Promise<StreamableFile> {
    need(p);
    const doc = id(rawDoc);
    const file = id(rawFile);
    const [row] = await this.db.withTenant(p.tenantId, (tx) =>
      tx.query<{ content_type: DocumentType }>(GET_FILE_SQL, [p.tenantId, p.userId, doc, file]),
    );
    if (!row) throw new NotFoundException();
    const bytes = await this.storage.get(documentFileKey(p.tenantId, doc, file)).catch(unavailable);
    if (!bytes) throw new NotFoundException();
    // PDF-ийг манай домэйн дээр нээхгүй: дотор нь скрипт байж болно. Нэр өгөхгүй: өгвөл вэбийн `download` нэрийг дардаг.
    res.header('Content-Disposition', row.content_type === 'application/pdf' ? 'attachment' : 'inline');
    return new StreamableFile(bytes, { type: row.content_type, length: bytes.length });
  }

  @Delete('unit-documents/:document_id/files/:file_id')
  @HttpCode(204)
  async removeFile(@CurrentPrincipal() p: Principal, @Param('document_id') rawDoc: string, @Param('file_id') rawFile: string): Promise<void> {
    need(p);
    const doc = id(rawDoc);
    const file = id(rawFile);
    await this.db.withTenant(p.tenantId, async (tx) => {
      await this.lock(tx, p, doc);
      if ((await tx.query(DELETE_FILE_SQL, [p.tenantId, doc, file])).length === 0) throw new NotFoundException();
    });
    await this.storage.removeQuietly([documentFileKey(p.tenantId, doc, file)]);
  }

  private async lock(tx: TenantTx, p: Principal, doc: string): Promise<void> {
    if ((await tx.query(LOCK_SQL, [p.tenantId, p.userId, doc])).length === 0) throw new NotFoundException();
  }

  private async read(tx: TenantTx, p: Principal, doc: string): Promise<UnitDocument> {
    const [r] = await tx.query<Row>(GET_SQL, [p.tenantId, p.userId, doc]);
    if (!r) throw new Error('баримт хэрэглэгчид харагдсангүй');
    return view(r);
  }

  private async checkRoom(tx: TenantTx, p: Principal, doc: string, size: number): Promise<void> {
    await this.lock(tx, p, doc);
    const [u] = await tx.query<{ files: number; bytes: number }>(USAGE_SQL, [p.tenantId, doc]);
    if ((u?.files ?? 0) >= MAX_FILES) throw new ConflictException(`Нэг баримтад ${String(MAX_FILES)}-аас олон файл болохгүй`);
    if ((u?.bytes ?? 0) + size > MAX_TENANT_BYTES) throw new ConflictException('Байгууллагын хавсралтын зай дүүрсэн');
  }
}
