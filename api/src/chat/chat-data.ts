// Чатын хоёр талын нийтлэг хэсэг (ADR-0022 §6). Харагдах эрхийг дуудагч controller шалгасан байна.
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  PayloadTooLargeException,
  StreamableFile,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { z } from 'zod';
import type { Principal } from '../auth/principal';
import { FILE_EXTENSION, type FileType, type ImageType, MAX_IMAGE_BYTES, sniffFile, sniffImage } from '../common/image';
import { DatabaseService } from '../db/database.service';
import type { TenantTx } from '../db/with-tenant';
import { unavailable } from '../storage/http';
import { ObjectStorage } from '../storage/object-storage';
import { ChatSignal } from './chat-signal';

export const chatPhotoKey = (tenant: string, driver: string, photo: string): string =>
  `t/${tenant}/drivers/${driver}/chat/${photo}`;

/** Зургаас бусад файл. `alias` — chat_messages. */
export const chatFile = (alias: string): string =>
  `CASE WHEN ${alias}.file_name IS NOT NULL THEN json_build_object('name', ${alias}.file_name, 'size', ${alias}.file_size) END`;
export interface ChatFile {
  name: string;
  size: number;
}

export type Side = 'driver' | 'staff';

const SELECT = `SELECT m.seq::int AS seq, m.id::text AS id, m.sender,
         CASE WHEN m.sender = 'staff' THEN u.display_name END AS author, m.body,
         m.photo_id IS NOT NULL AND m.file_name IS NULL AS photo, ${chatFile('m')} AS file,
         CASE WHEN o.id IS NOT NULL THEN json_build_object('id', o.id, 'number', o.number) END AS "order",
         m.written_at, m.received_at
    FROM chat_messages m
    LEFT JOIN users u ON u.tenant_id = m.tenant_id AND u.id = m.author_id
    LEFT JOIN orders o ON o.tenant_id = m.tenant_id AND o.id = m.order_id
   WHERE m.tenant_id = $1 AND m.driver_id = $2::uuid`;
const OLDER_SQL = `${SELECT} AND ($3::bigint IS NULL OR m.seq < $3) ORDER BY m.seq DESC LIMIT $4`;
const NEWER_SQL = `${SELECT} AND m.seq > $3::bigint ORDER BY m.seq LIMIT $4`;
const ONE_SQL = `${SELECT} AND m.id = $3::uuid`;
const THREAD_SQL = `SELECT t.driver_read_seq::int AS driver_read, t.staff_read_seq::int AS staff_read
    FROM chat_threads t WHERE t.tenant_id = $1 AND t.driver_id = $2::uuid`;
const DRIVER_UNREAD_SQL = `SELECT count(*)::int AS n FROM chat_threads t
    JOIN chat_messages m ON m.tenant_id = t.tenant_id AND m.driver_id = t.driver_id AND m.seq > t.driver_read_seq AND m.sender = 'staff'
   WHERE t.tenant_id = $1 AND t.driver_id = $2::uuid`;
const POST_SQL = `SELECT result FROM app.post_chat_message($1::uuid, $2::uuid, $3, $4::uuid, $5, $6::uuid, $7, $8::uuid, $9::timestamptz, $10, $11::int)`;
const READ_SQL: Record<Side, string> = {
  driver: `UPDATE chat_threads SET driver_read_seq = least($3::bigint, last_seq)
    WHERE tenant_id = $1 AND driver_id = $2::uuid AND driver_read_seq < least($3::bigint, last_seq) RETURNING driver_id`,
  staff: `UPDATE chat_threads SET staff_read_seq = least($3::bigint, last_seq)
    WHERE tenant_id = $1 AND driver_id = $2::uuid AND staff_read_seq < least($3::bigint, last_seq) RETURNING driver_id`,
};
const PHOTO_SQL = `SELECT photo_id::text AS photo_id, photo_type, file_name FROM chat_messages
   WHERE tenant_id = $1 AND driver_id = $2::uuid AND id = $3::uuid AND photo_id IS NOT NULL`;

const guid = (name: string) => z.guid({ error: `${name}: UUID биш` }).transform((v) => v.toLowerCase());
export const messageId = guid('id');
export const orderId = guid('order_id').nullish();
export const messageText = z
  .string({ error: 'body: бичвэр алга' })
  .trim()
  .min(1, { error: 'body: хоосон байж болохгүй' })
  .max(2000, { error: 'body: 2000 тэмдэгтээс ихгүй' });
const seq = (name: string) =>
  z.coerce.number({ error: `${name}: тоо биш` }).int().min(0).max(Number.MAX_SAFE_INTEGER, { error: `${name}: хэт их` });
export const PageQuery = z
  .object({
    before: seq('before').optional(),
    after: seq('after').optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine((q) => q.before === undefined || q.after === undefined, { error: 'before, after-ийн нэгийг л өгнө' });
export const ReadBody = z.strictObject({ seq: z.int({ error: 'seq: бүхэл тоо биш' }).min(1) });

interface Row {
  seq: number;
  id: string;
  sender: Side;
  author: string | null;
  body: string | null;
  photo: boolean;
  file: ChatFile | null;
  order: { id: string; number: number } | null;
  written_at: Date;
  received_at: Date;
}
export interface MessageView extends Omit<Row, 'written_at' | 'received_at'> {
  written_at: string;
  received_at: string;
}
export interface MessagePage {
  /** `seq`-ийн өсөхөөр. */
  data: MessageView[];
  /** Асуусан чиглэлд цааш бий. */
  more: boolean;
  /** Тал бүрийн уншсан сүүлийн `seq`. */
  read: { driver: number; staff: number };
}
/** Хөтчөөс percent-кодлосон нэр. Зам, удирдах тэмдэг, бичих чиглэл солих тэмдэг (`fdp.exe` ↔ `exe.pdf`) орохгүй. */
export function fileName(raw: string | undefined, type: FileType): string {
  let name: string;
  try {
    name = decodeURIComponent(raw ?? '');
  } catch {
    throw new BadRequestException('X-File-Name: буруу кодлол');
  }
  name = name.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, '').split(/[/\\]/).at(-1)?.trim() ?? '';
  const ext = FILE_EXTENSION[type];
  const base = name.toLowerCase().endsWith(ext) ? name.slice(0, -ext.length) : name;
  if (base.trim() === '') throw new BadRequestException('X-File-Name: файлын нэр алга');
  return Array.from(base).slice(0, 180).join('') + ext;
}

export interface NewMessage {
  id: string;
  body: string | null;
  order: string | null;
  writtenAt: string;
}
const rfc5987 = (s: string): string =>
  encodeURIComponent(s).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const view = (r: Row): MessageView => ({
  ...r,
  written_at: r.written_at.toISOString(),
  received_at: r.received_at.toISOString(),
});

@Injectable()
export class ChatData {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
    @Inject(ChatSignal) private readonly signal: ChatSignal,
  ) {}

  async page(tx: TenantTx, tenant: string, driver: string, q: z.infer<typeof PageQuery>): Promise<MessagePage> {
    const newer = q.after !== undefined;
    const rows = await tx.query<Row>(newer ? NEWER_SQL : OLDER_SQL, [tenant, driver, q.after ?? q.before ?? null, q.limit + 1]);
    const [t] = await tx.query<{ driver_read: number; staff_read: number }>(THREAD_SQL, [tenant, driver]);
    const data = rows.slice(0, q.limit).map(view);
    return {
      data: newer ? data : data.reverse(),
      more: rows.length > q.limit,
      read: { driver: t?.driver_read ?? 0, staff: t?.staff_read ?? 0 },
    };
  }

  async driverUnread(tx: TenantTx, tenant: string, driver: string): Promise<number> {
    return (await tx.query<{ n: number }>(DRIVER_UNREAD_SQL, [tenant, driver]))[0]?.n ?? 0;
  }

  /** `check` — энэ хүн энэ жолоочид, энэ захиалгыг хавсаргаж бичиж болох эсэх; мессеж бичих transaction-д нь ажиллана. */
  async post(p: Principal, driver: string, side: Side, m: NewMessage, check: (tx: TenantTx) => Promise<void>): Promise<MessageView> {
    return this.#write(p, driver, side, m, null, check);
  }

  async postFile(
    p: Principal, driver: string, side: Side, m: NewMessage, body: unknown, rawName: string | undefined, check: (tx: TenantTx) => Promise<void>,
  ): Promise<MessageView> {
    if (!Buffer.isBuffer(body)) throw new UnsupportedMediaTypeException('Зураг, PDF, .docx эсвэл .xlsx илгээнэ');
    const image = sniffImage(body);
    if (image && body.length > MAX_IMAGE_BYTES) throw new PayloadTooLargeException('Зураг 5 MB-аас ихгүй');
    const document = image ? null : sniffFile(body);
    const type = image ?? document;
    if (!type) throw new BadRequestException('Файл нь зураг (JPEG, PNG, WebP), PDF, макрогүй .docx, .xlsx биш');
    const file = document ? { name: fileName(rawName, document), size: body.length } : null;
    // Эрхгүй хүсэлт, дахин илгээсэн зураг сан руу бичихгүй.
    const old = await this.db.withTenant(p.tenantId, async (tx) => {
      await check(tx);
      return (await tx.query<Row>(ONE_SQL, [p.tenantId, driver, m.id]))[0];
    });
    if (old) return this.#write(p, driver, side, m, null, check);
    const photo = randomUUID();
    const key = chatPhotoKey(p.tenantId, driver, photo);
    await this.storage.put(key, body, type).catch(unavailable);
    const drop = () => this.storage.removeQuietly([key]);
    try {
      // Зэрэг ирсэн ижил хүсэлт түрүүлсэн бол энэ хуулбар илүүдэнэ.
      return await this.#write(p, driver, side, m, { id: photo, type, file }, check, drop);
    } catch (err) {
      await drop();
      throw err;
    }
  }

  async #write(
    p: Principal, driver: string, side: Side, m: NewMessage, photo: { id: string; type: ImageType | FileType; file: ChatFile | null } | null,
    check: (tx: TenantTx) => Promise<void>, onDuplicate?: () => Promise<void>,
  ): Promise<MessageView> {
    const { result, row } = await this.db.withTenant(p.tenantId, async (tx) => {
      await check(tx);
      const [r] = await tx.query<{ result: string }>(POST_SQL, [
        driver, m.id, side, p.userId, m.body, photo?.id ?? null, photo?.type ?? null, m.order, m.writtenAt,
        photo?.file?.name ?? null, photo?.file?.size ?? null,
      ]);
      if (r?.result === 'conflict') throw new ConflictException('id: өөр мессежид ашигласан');
      return { result: r?.result, row: (await tx.query<Row>(ONE_SQL, [p.tenantId, driver, m.id]))[0] };
    });
    if (!row) throw new Error('мессеж бичигдсэнгүй');
    if (result === 'ok') this.signal.changed(p.tenantId, driver);
    else await onDuplicate?.();
    return view(row);
  }

  async read(p: Principal, driver: string, side: Side, upTo: number, check?: (tx: TenantTx) => Promise<void>): Promise<void> {
    const moved = await this.db.withTenant(p.tenantId, async (tx) => {
      await check?.(tx);
      return tx.query(READ_SQL[side], [p.tenantId, driver, upTo]);
    });
    if (moved.length > 0) this.signal.changed(p.tenantId, driver);
  }

  /** `photo` — зураг хуудсанд харагдана; `file` — баримт зөвхөн татагдана. */
  async download(
    p: Principal, driver: string, id: string, kind: 'photo' | 'file', res: { header(name: string, value: string): unknown },
    check?: (tx: TenantTx) => Promise<void>,
  ): Promise<StreamableFile> {
    const [row] = await this.db.withTenant(p.tenantId, async (tx) => {
      await check?.(tx);
      return tx.query<{ photo_id: string; photo_type: ImageType | FileType; file_name: string | null }>(PHOTO_SQL, [p.tenantId, driver, id]);
    });
    if (!row || (row.file_name === null) !== (kind === 'photo')) throw new NotFoundException();
    const bytes = await this.storage.get(chatPhotoKey(p.tenantId, driver, row.photo_id)).catch(unavailable);
    if (!bytes) throw new NotFoundException();
    res.header('Content-Disposition', row.file_name === null ? 'inline' : `attachment; filename*=UTF-8''${rfc5987(row.file_name)}`);
    // Файл өөрчлөгддөггүй; хувийн кэш л.
    res.header('Cache-Control', 'private, max-age=3600');
    res.header('X-Content-Type-Options', 'nosniff');
    res.header('Content-Security-Policy', "default-src 'none'; sandbox");
    return new StreamableFile(bytes, { type: row.photo_type, length: bytes.length });
  }
}
