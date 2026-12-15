import { Controller, ForbiddenException, Header, HttpCode, Inject, Post } from '@nestjs/common';
import { CurrentPrincipal, type Principal } from '../auth/principal';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { type RealtimeToken, signRealtimeToken } from './realtime-token';

@Controller('v1/realtime')
export class RealtimeController {
  constructor(@Inject(ENV) private readonly env: Env) {}

  /**
   * Газрын зургийн бодит цагийн шинэчлэлийн токен. `units:<tenant>` суваг tenant-ийн БҮХ машиныг агуулдаг
   * тул зөвхөн `unit_access = 'all'` хэрэглэгчид олгоно; бүлгийн эрхтэй хэрэглэгчид — бүлгийн суваг
   * (ACL-тэй) хэрэгжтэл 403 (тэд эхний төлөвийг `GET /v1/states`-ээр авна). Токен нь хадгалагдахгүй —
   * хугацаа нь богино (CENTRIFUGO_TOKEN_TTL_SEC), клиент дуусахаас өмнө дахин авна.
   */
  @Post('token')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async token(@CurrentPrincipal() p: Principal): Promise<RealtimeToken & { url: string }> {
    if (!p.permissions.includes('positions.view') || p.unitAccess !== 'all') throw new ForbiddenException();
    const token = await signRealtimeToken(p.userId, p.tenantId, {
      hmacSecret: this.env.CENTRIFUGO_TOKEN_HMAC_SECRET,
      ttlSec: this.env.CENTRIFUGO_TOKEN_TTL_SEC,
    });
    return { ...token, url: this.env.CENTRIFUGO_WS_URL };
  }
}
