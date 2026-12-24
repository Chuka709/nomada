import { z } from 'zod';
import { KeycloakAdmin, type KeycloakAdminOptions } from './keycloak-admin';

// Keycloak-ийн нэвтрэлтийн үйл явдал (M09). Тусдаа client: зөвхөн `view-events` эрхтэй, хэрэглэгч хардаг ч үгүй.

const Events = z.array(
  z.object({
    id: z.uuid(),
    time: z.number().int(),
    type: z.enum(['LOGIN', 'LOGIN_ERROR']),
    // Байхгүй: ийм нэртэй хүн алга.
    userId: z.string().optional(),
    sessionId: z.string().optional(),
    ipAddress: z.string().optional(),
    error: z.string().optional(),
  }),
);
export interface LoginEvent {
  id: string;
  at: number;
  subject: string | null;
  error: string | null;
  session: string | null;
  ip: string | null;
}

export class LoginEventSource {
  readonly #kc: KeycloakAdmin;
  constructor(o: Omit<KeycloakAdminOptions, 'offMessage'>) {
    this.#kc = new KeycloakAdmin({ ...o, offMessage: 'Нэвтрэлтийн түүх тохируулагдаагүй' });
  }

  /** `from`-оос хойшхыг хуучнаас шинэ рүү. */
  async page(from: Date, first: number, max: number): Promise<LoginEvent[]> {
    const q = new URLSearchParams({ dateFrom: String(from.getTime()), direction: 'asc', first: String(first), max: String(max) });
    q.append('type', 'LOGIN');
    q.append('type', 'LOGIN_ERROR');
    const rows = await this.#kc.json(await this.#kc.call('GET', `/events?${q.toString()}`), Events);
    return rows.map((e) => ({
      id: e.id,
      at: e.time,
      subject: e.userId ?? null,
      error: e.type === 'LOGIN' ? null : (e.error ?? 'unknown'),
      session: e.sessionId ?? null,
      ip: e.ipAddress ?? null,
    }));
  }
}
