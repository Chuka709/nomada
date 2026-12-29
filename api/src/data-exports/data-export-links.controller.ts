import { Body, Controller, GoneException, Header, HttpCode, Inject, Post, type StreamableFile } from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/principal';
import { setActor } from '../common/actor';
import { DatabaseService } from '../db/database.service';
import { parseInvite } from '../driver-app/invite';
import { parse } from '../drivers/shared';
import { ObjectStorage } from '../storage/object-storage';
import { downloadExport } from './download';

// OpenAPI `checkDataExportLink`, `downloadDataExportByLink` (M09): нэвтэрч чадахгүй эзэнд дэмжлэгийн илгээсэн холбоос.
// Эрх нь холбоосын 256 битийн token; биед ирнэ, URL-д хэзээ ч үгүй.

const TokenBody = z.strictObject({ token: z.string().max(200) });
const LINK_SQL = 'SELECT export_id::text, user_id::text, user_name, organization FROM app.data_export_link($1)';
const INFO_SQL = 'SELECT bytes::float8 AS bytes, expires_at FROM data_exports WHERE tenant_id = $1 AND id = $2';

const gone = (): GoneException => new GoneException('Холбоос хүчингүй болсон. Nomada-гийн дэмжлэгээс шинийг аваарай');
interface Link {
  tenantId: string;
  export_id: string;
  user_id: string;
  user_name: string;
  organization: string;
}

@Public()
@Controller('v1/data-export-links')
export class DataExportLinksController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(ObjectStorage) private readonly storage: ObjectStorage,
  ) {}

  @Post('check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async check(@Body() body: unknown): Promise<{ organization: string; bytes: number; expires_at: Date }> {
    const l = await this.#open(body);
    const [e] = await this.db.withTenant(l.tenantId, (tx) => tx.query<{ bytes: number; expires_at: Date }>(INFO_SQL, [l.tenantId, l.export_id]));
    if (!e) throw gone();
    return { organization: l.organization, ...e };
  }

  @Post('file')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @Header('X-Content-Type-Options', 'nosniff')
  async file(@Body() body: unknown): Promise<StreamableFile> {
    const l = await this.#open(body);
    setActor({ kind: 'user', id: l.user_id, name: l.user_name });
    const file = await downloadExport(this.db, this.storage, l.tenantId, l.export_id, 'link');
    if (!file) throw gone();
    return file;
  }

  async #open(body: unknown): Promise<Link> {
    const invite = parseInvite(parse(TokenBody, body).token, 'exp');
    if (!invite) throw gone();
    const [row] = await this.db.withTenant(invite.tenantId, (tx) => tx.query<Omit<Link, 'tenantId'>>(LINK_SQL, [invite.hash]));
    if (!row) throw gone();
    return { tenantId: invite.tenantId, ...row };
  }
}
