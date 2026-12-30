import { Body, Controller, ForbiddenException, GoneException, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import { AllowInactiveTenant, CurrentPrincipal, type Principal, Public, SupportView } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { newInvite, parseInvite } from '../driver-app/invite';
import { parse } from '../drivers/shared';

// Дэмжлэгийн ажилтан хэрэглэгчээр нэвтэрч харах (ADR-0030): холбоосыг session болгох, дуусгах. Эрхийн шалгалт нь AuthGuard-д.

const TokenBody = z.strictObject({ token: z.string().max(200) });
const OPEN_SQL = 'SELECT expires_at, user_id::text, email, name FROM app.open_support_view($1, $2)';
const END_SQL = 'SELECT app.end_support_view($1)';
const gone = (): GoneException => new GoneException('Холбоос хүчингүй болсон. Админ вэбээс шинээр нээнэ үү');

/** OpenAPI `SupportViewSession`. */
export interface SupportViewSession {
  token: string;
  expires_at: Date;
  user_id: string;
  email: string | null;
  name: string;
}

@Controller('v1/support-view')
export class SupportViewController {
  constructor(@Inject(DatabaseService) private readonly db: DatabaseService) {}

  /** Нэг удаа. Байгууллагын үйлдлийн бүртгэлд нэг transaction-д бичигдэнэ. */
  @Public()
  @Post('open')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async open(@Body() body: unknown): Promise<SupportViewSession> {
    const link = parseInvite(parse(TokenBody, body).token, 'spl');
    if (!link) throw gone();
    const session = newInvite(link.tenantId, 'sup');
    const [row] = await this.db.withTenant(link.tenantId, (tx) =>
      tx.query<Omit<SupportViewSession, 'token'>>(OPEN_SQL, [link.hash, session.hash]),
    );
    if (!row) throw gone();
    return { token: session.token, ...row };
  }

  @SupportView()
  @AllowInactiveTenant()
  @Post('end')
  @HttpCode(204)
  async end(@CurrentPrincipal() p: Principal): Promise<void> {
    const view = p.supportView;
    if (!view) throw new ForbiddenException();
    await this.db.withTenant(p.tenantId, (tx) => tx.query(END_SQL, [view.id]));
  }
}
