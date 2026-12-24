import { Controller, Delete, ForbiddenException, Get, Header, HttpCode, Inject, NotFoundException, Param } from '@nestjs/common';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { DatabaseService } from '../db/database.service';
import { pathId } from '../drivers/shared';
import { covers, manage } from './access';
import { type DeviceOwner, DeviceSessions, type SessionList } from './device-sessions';
import { load, target } from './users.controller';

// OpenAPI `listUserSessions` … `endUserSessions` (M09): утас, компьютераа гээсэн ажилтны төхөөрөмжийг гаргах. Бүртгэл нь
// идэвхтэй үлдэнэ. Хэн гаргасныг trigger үйлдлийн бүртгэлд бичнэ.
@Controller('v1/users/:user_id/sessions')
export class UserSessionsController {
  constructor(
    @Inject(DatabaseService) private readonly db: DatabaseService,
    @Inject(DeviceSessions) private readonly sessions: DeviceSessions,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  async list(@CurrentPrincipal() p: Principal, @Param('user_id') raw: string): Promise<SessionList> {
    manage(p);
    const id = pathId(raw);
    const r = await this.db.withTenant(p.tenantId, (tx) => load(tx, p, id));
    if (r.id === p.userId) throw new ForbiddenException('Өөрийнхөө төхөөрөмжийг «Нэвтэрсэн төхөөрөмж» хуудаснаас харна');
    if (!covers(p.permissions, r.permissions)) throw new ForbiddenException('Танаас илүү эрхтэй хэрэглэгчийн төхөөрөмжийг харах боломжгүй');
    return r.subject === null ? { data: [], other_push_devices: 0 } : this.sessions.list(owner(p, r.id, r.subject));
  }

  @Delete(':session_id')
  @HttpCode(204)
  async end(@CurrentPrincipal() p: Principal, @Param('user_id') raw: string, @Param('session_id') session: string): Promise<void> {
    const o = await this.#target(p, raw);
    if (!o || !(await this.sessions.end(o, session))) throw new NotFoundException('Энэ төхөөрөмж аль хэдийн гарсан байна');
  }

  @Delete()
  @HttpCode(204)
  async endAll(@CurrentPrincipal() p: Principal, @Param('user_id') raw: string): Promise<void> {
    const o = await this.#target(p, raw);
    if (o) await this.sessions.endOthers(o);
  }

  /** `null` — урилгаа хараахан хүлээж аваагүй. */
  async #target(p: Principal, raw: string): Promise<DeviceOwner | null> {
    manage(p);
    const id = pathId(raw);
    const r = await this.db.withTenant(p.tenantId, (tx) => target(tx, p, id));
    return r.subject === null ? null : owner(p, r.id, r.subject);
  }
}

const owner = (p: Principal, userId: string, sub: string): DeviceOwner => ({ tenantId: p.tenantId, userId, sub, keep: null });
