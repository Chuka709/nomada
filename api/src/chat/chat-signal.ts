import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';

/** Байгууллагын `chat.use` эрхтэй хүмүүс. */
export const staffChatChannel = (tenantId: string): string => `chat:${tenantId.toLowerCase()}`;
/** Нэг жолоочийн апп. */
export const driverChatChannel = (tenantId: string, driverId: string): string =>
  `chat:${tenantId.toLowerCase()}:${driverId.toLowerCase()}`;

const TIMEOUT_MS = 2_000;

/**
 * «Яриа өөрчлөгдлөө» дохио (ADR-0022 §6). Агуулгагүй: бичвэр, жолоочийн id сувагт орохгүй, клиент жагсаалтаас эрхээрээ
 * дахин уншина. Алдагдвал клиент үе үе асууж нөхнө — мессеж бичихийг хэзээ ч унагахгүй, саатуулахгүй.
 */
@Injectable()
export class ChatSignal {
  readonly #log = new Logger('ChatSignal');

  constructor(@Inject(ENV) private readonly env: Pick<Env, 'CENTRIFUGO_API_URL' | 'CENTRIFUGO_API_KEY'>) {}

  changed(tenantId: string, driverId: string): void {
    void this.#send([staffChatChannel(tenantId), driverChatChannel(tenantId, driverId)]).catch((err: unknown) => {
      this.#log.warn(`дохио явсангүй: ${String(err)}`);
    });
  }

  async #send(channels: string[]): Promise<void> {
    const res = await fetch(`${this.env.CENTRIFUGO_API_URL}/api/broadcast`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': this.env.CENTRIFUGO_API_KEY },
      body: JSON.stringify({ channels, data: { type: 'chat' } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
    // Centrifugo алдааг 200 хариунд буцаадаг.
    const body = (await res.json()) as { error?: { message?: string } };
    if (body.error) throw new Error(body.error.message ?? 'Centrifugo');
  }
}
