import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';

const Reply = z.object({ error: z.object({ message: z.string().optional() }).optional() });

/** Вэб энэ кодоор тасарвал шинэ токен авч дахин холбогдоно (`web/src/realtime/kick.ts`); бусад код бол бүрмөсөн салгана. */
export const RENEW_CODE = 4500;

/** Хаагдсан хэрэглэгчийн нээлттэй WebSocket-ийг таслана: эс бөгөөс токены хугацаа (10 минут) дуустал байршил хүлээн авна. */
@Injectable()
export class RealtimeKick {
  readonly #log = new Logger('RealtimeKick');
  constructor(@Inject(ENV) private readonly env: Pick<Env, 'CENTRIFUGO_API_URL' | 'CENTRIFUGO_API_KEY'>) {}

  /** Алдаа гарвал лог: шинэ токен олгохгүй тул хамгийн ихдээ токены хугацаанд үлдэнэ. */
  disconnectQuietly(userId: string): Promise<void> {
    return this.#disconnect({ user: userId });
  }
  /** Нэг төхөөрөмжийг гаргасан: аль холболт нь түүнийх болохыг Centrifugo мэдэхгүй. Бүгд шинэ токен авна, гаргасанд нь олгохгүй. */
  renewQuietly(userId: string): Promise<void> {
    return this.#disconnect({ user: userId, disconnect: { code: RENEW_CODE, reason: 'renew token' } });
  }

  async #disconnect(command: object): Promise<void> {
    try {
      const res = await fetch(`${this.env.CENTRIFUGO_API_URL}/api/disconnect`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': this.env.CENTRIFUGO_API_KEY },
        body: JSON.stringify(command),
        signal: AbortSignal.timeout(2_000),
      });
      if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
      // Centrifugo алдааг 200 хариунд буцаадаг.
      const body = Reply.parse(await res.json());
      if (body.error) throw new Error(body.error.message ?? 'Centrifugo');
    } catch (err) {
      this.#log.warn(`Нээлттэй холболтыг таслаж чадсангүй: ${err instanceof Error ? err.message : 'алдаа'}`);
    }
  }
}
