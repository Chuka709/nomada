import { BadRequestException, Body, Controller, ForbiddenException, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { z } from 'zod';
import { type Module, moduleOff } from '../access/modules';
import { CurrentPrincipal, type Principal, SupportView } from '../auth/principal';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { staffChatChannel } from '../chat/chat-signal';
import { DatabaseService } from '../db/database.service';
import { alertsChannel, groupChannel, MAX_CHANNELS, type RealtimeToken, signRealtimeToken, unitsChannel } from './realtime-token';

/**
 * Хэрэглэгчид олгосон бүлгүүдээс өвөг бүлэг нь мөн олгогдсоныг хасна: stream машиныг бүлэг ба бүх өвөг
 * бүлгийн сувагт нийтэлдэг тул өвгийн суваг дэд бүлгийн машинуудыг аль хэдийн агуулна (давхар мессежгүй,
 * цөөн суваг). RLS (withTenant) — зөвхөн өөрийн tenant-ийн бүлэг. ACL-ийн тодорхойлолт (`app.visible_unit_ids`:
 * олгосон бүлэг + дэд бүлгүүд) ба stream-ийн өвөг бүлгийн нийтлэл хоёулаа энэ сувгийн олонлогтой нийцнэ.
 */
const GRANTED_ROOTS_SQL = `
  WITH RECURSIVE granted AS (
    SELECT group_id FROM user_unit_groups WHERE tenant_id = $1 AND user_id = $2
  ), up AS (
    SELECT g.group_id AS root, ug.parent_id AS id, 1 AS depth
      FROM granted g JOIN unit_groups ug ON ug.tenant_id = $1 AND ug.id = g.group_id
     WHERE ug.parent_id IS NOT NULL
    UNION ALL
    SELECT up.root, ug.parent_id, up.depth + 1
      FROM up JOIN unit_groups ug ON ug.tenant_id = $1 AND ug.id = up.id
     WHERE ug.parent_id IS NOT NULL AND up.depth < 64
  )
  SELECT g.group_id::text AS id
    FROM granted g
   WHERE NOT EXISTS (SELECT 1 FROM up JOIN granted a ON a.group_id = up.id WHERE up.root = g.group_id)
   ORDER BY g.group_id`;

// Биегүй хүсэлт — байршил (өмнөх клиентүүд).
const TokenBody = z.strictObject({ purpose: z.enum(['positions', 'alerts', 'chat']).default('positions') });

@Controller('v1/realtime')
export class RealtimeController {
  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(DatabaseService) private readonly db: DatabaseService,
  ) {}

  /**
   * Газрын зургийн бодит цагийн шинэчлэлийн токен (ADR-0011). `unit_access = 'all'` → tenant-ийн `units:<tenant>`
   * суваг; `groups` → олгосон бүлэг бүрийн `groups:<tenant>:<group>` (дэд бүлгийн машинууд өвгийн сувагт ордог тул
   * өвөг нь олгогдсон бүлгийг хасна). Бүлэггүй эсвэл > MAX_CHANNELS бол 403 (эхний төлөв `GET /v1/states`-ээр).
   * Токен хадгалагдахгүй, хугацаа богино (CENTRIFUGO_TOKEN_TTL_SEC): эрх хасагдсаныг дараагийн токен тусгана.
   *
   * `purpose = alerts` → зөвхөн хэрэглэгчийн өөрийн анхааруулгын суваг (ADR-0019): stream хүлээн авагчийг илгээх бүрт
   * эрхээр нь тооцдог тул бүлгийн хязгаар энд хамаарахгүй.
   *
   * `purpose = chat` → «яриа өөрчлөгдлөө» гэсэн агуулгагүй дохио (ADR-0022 §6): эрх `chat.use`, агуулгыг жагсаалтаас уншина.
   */
  @SupportView()
  @Post('token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async token(@CurrentPrincipal() p: Principal, @Body() body: unknown): Promise<RealtimeToken & { url: string }> {
    const parsed = TokenBody.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException('purpose: positions | alerts | chat');
    const chat = parsed.data.purpose === 'chat';
    if (chat && p.supportView) throw new ForbiddenException('дэмжлэгийн харах горимд чат хаалттай');
    if (!p.permissions.includes(chat ? 'chat.use' : 'positions.view')) throw new ForbiddenException();
    const need: Module | null = chat ? 'delivery' : parsed.data.purpose === 'alerts' ? 'alerts' : null;
    if (need && !p.modules.includes(need)) throw moduleOff(need);
    let channels: string[];
    if (chat) {
      channels = [staffChatChannel(p.tenantId)];
    } else if (parsed.data.purpose === 'alerts') {
      channels = [alertsChannel(p.tenantId, p.userId)];
    } else if (p.unitAccess === 'all') {
      channels = [unitsChannel(p.tenantId)];
    } else {
      const rows = await this.db.withTenant(p.tenantId, (tx) =>
        tx.query<{ id: string }>(GRANTED_ROOTS_SQL, [p.tenantId, p.userId]),
      );
      if (rows.length === 0) throw new ForbiddenException('бүлэг олгогдоогүй');
      if (rows.length > MAX_CHANNELS) throw new ForbiddenException(`бүлэг > ${MAX_CHANNELS}`);
      channels = rows.map((r) => groupChannel(p.tenantId, r.id));
    }
    const token = await signRealtimeToken(p.userId, channels, {
      hmacSecret: this.env.CENTRIFUGO_TOKEN_HMAC_SECRET,
      // Харах горим дууссаны дараа холболт үлдэхгүй.
      ttlSec: p.supportView
        ? Math.max(1, Math.min(this.env.CENTRIFUGO_TOKEN_TTL_SEC, Math.floor((p.supportView.expiresAt.getTime() - Date.now()) / 1000)))
        : this.env.CENTRIFUGO_TOKEN_TTL_SEC,
    });
    return { ...token, url: this.env.CENTRIFUGO_WS_URL };
  }
}
