import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Header,
  HttpCode,
  Inject,
  Post,
} from '@nestjs/common';
import { z } from 'zod';
import { Public } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { weakPin } from '../driver-app/invite';
import { parse } from '../drivers/shared';
import { InstallerIdp } from './installer-idp';
import { gone, inviteOf, Token } from './shared';

// OpenAPI `checkInstallerInvite`, `activateInstaller` (ADR-0023 §2): нэвтрэлтгүй, эрх нь холбоосын 256 битийн token.

const INFO_SQL = `SELECT j.installer_name AS name, j.installer_login AS login, t.name AS organization,
         app.installation_invite_mode($2) AS mode
    FROM installation_invites i
    JOIN installation_jobs j ON j.tenant_id = i.tenant_id AND j.id = i.job_id
    JOIN tenants t ON t.id = i.tenant_id
   WHERE i.tenant_id = $1 AND i.token_hash = $2`;
const BEGIN_SQL = 'SELECT app.begin_installer($1, $2::uuid) AS result';
const FINISH_SQL = 'SELECT app.finish_installer($1, $2::uuid, $3) AS done';

const CheckBody = z.strictObject({ token: Token });
const ActivateBody = z.strictObject({ token: Token, pin: z.string().regex(/^\d{6}$/, { error: 'pin: 6 оронтой тоо' }) });

interface Info {
  name: string;
  login: string;
  organization: string;
  mode: 'set_pin' | 'sign_in';
}
const conflict = (code: string, message: string): ConflictException =>
  new ConflictException({ statusCode: 409, error: 'Conflict', code, message });

@Controller('v1/installer-activation')
@Public()
export class InstallerActivationController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(InstallerIdp) private readonly idp: InstallerIdp,
  ) {}

  @Post('check')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async check(@Body() body: unknown): Promise<Info> {
    return this.#info(parse(CheckBody, body).token);
  }

  @Post()
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async activate(@Body() body: unknown): Promise<{ login: string }> {
    const b = parse(ActivateBody, body);
    const { login } = await this.#info(b.token);
    const weak = weakPin(b.pin, login);
    if (weak) throw new BadRequestException(weak);

    const { tenantId, hash } = inviteOf(b.token);
    const claim = randomUUID();
    const [begun] = await this.db.withTenant(tenantId, (tx) => tx.query<{ result: string }>(BEGIN_SQL, [hash, claim]));
    if (begun?.result === 'sign_in') throw conflict('sign_in', 'Та бүртгэлтэй байна. Өөрийн PIN-ээр нэвтэрнэ үү');
    if (begun?.result === 'busy') throw conflict('busy', 'PIN яг одоо тавигдаж байна. Хагас минутын дараа дахин оролдоно уу');
    if (begun?.result !== 'ok') throw gone();

    const finish = async (subject: string | null): Promise<boolean> => {
      const [r] = await this.db.withTenant(tenantId, (tx) =>
        tx.query<{ done: boolean }>(FINISH_SQL, [hash, claim, subject]),
      );
      return r?.done === true;
    };
    let subject: string;
    try {
      subject = await this.idp.replace(login, b.pin);
    } catch (err) {
      await finish(null);
      throw err;
    }
    if (!(await finish(subject))) {
      await this.idp.removeQuietly(subject);
      throw gone();
    }
    return { login };
  }

  async #info(token: string): Promise<Info> {
    const { tenantId, hash } = inviteOf(token);
    const [r] = await this.db.withTenant(tenantId, (tx) =>
      tx.query<Omit<Info, 'mode'> & { mode: Info['mode'] | null }>(INFO_SQL, [tenantId, hash]),
    );
    if (!r?.mode) throw gone();
    return { ...r, mode: r.mode };
  }
}
