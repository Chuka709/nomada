import { Logger } from '@nestjs/common';
import { z } from 'zod';
import { KeycloakAdmin, type KeycloakAdminOptions } from './keycloak-admin';

// Харилцагчийн ажилтны realm-ийн (`gps`) хэрэглэгч. Нууц үг, нэг удаагийн кодыг зөвхөн Keycloak-ийн хуудсанд оруулна:
// энд зөвхөн холбоос илгээлгэнэ. Гадны дуудлага: сангийн transaction-ий дотор хэзээ ч дуудахгүй.

export interface UserAccount {
  email: string;
  name: string;
  tenantId: string;
  organization: string;
  /** Хоёр шатлалт нэвтрэлт заавал. */
  mfa: boolean;
}
export type UserIdpOptions = Omit<KeycloakAdminOptions, 'offMessage'> & {
  /** Холбоосоор орж дууссаны дараа буцах вэб. */
  webUrl: string;
  webClientId: string;
};

/** И-мэйл өөр байгууллагын бүртгэлд байна. */
export class EmailTakenError extends Error {}

const Rep = z.looseObject({
  id: z.string(),
  requiredActions: z.array(z.string()).optional(),
  attributes: z.record(z.string(), z.array(z.string())).optional(),
});
const Reps = z.array(Rep);
const Sessions = z.array(
  z.object({ id: z.string(), ipAddress: z.string().optional(), start: z.number(), lastAccess: z.number() }),
);
export type IdpSession = z.infer<typeof Sessions>[number];
const Credentials = z.array(z.object({ id: z.string(), type: z.string() }));

const PASSWORD = 'UPDATE_PASSWORD';
const TOTP = 'CONFIGURE_TOTP';
/** Холбоос хүчинтэй хугацаа. */
export const LINK_TTL_H = 72;
// Keycloak имэйлийг SMTP-д өгч дуустал хариу өгөхгүй.
const EMAIL_TIMEOUT_MS = 5_000;

export class UserIdp {
  readonly #log = new Logger('UserIdp');
  readonly #kc: KeycloakAdmin;

  constructor(private readonly o: UserIdpOptions) {
    this.#kc = new KeycloakAdmin({ ...o, offMessage: 'Хэрэглэгчийн бүртгэлийн удирдлага энэ серверт тохируулагдаагүй' });
  }

  /**
   * Шинэ бүртгэл (`sub`). Санд холбогдоогүй хүнд л дуудна: энэ байгууллагын ижил и-мэйлтэй үлдэгдэл бүртгэлийг (өмнөх
   * оролдлого тасарсан) устгаж дахин үүсгэнэ.
   */
  async create(a: UserAccount): Promise<string> {
    const body = {
      username: a.email,
      email: a.email,
      firstName: a.name,
      enabled: true,
      requiredActions: a.mfa ? [PASSWORD, TOTP] : [PASSWORD],
      attributes: { tenant_id: [a.tenantId], organization: [a.organization] },
    };
    let res = await this.#kc.call('POST', '/users', body);
    if (res.status === 409) {
      const found = await this.#kc.json(await this.#kc.call('GET', `/users?exact=true&username=${encodeURIComponent(a.email)}`), Reps);
      const own = found.find((u) => u.attributes?.['tenant_id']?.[0] === a.tenantId);
      if (!own) throw new EmailTakenError();
      this.#kc.done('DELETE /users/{id}', await this.#kc.call('DELETE', user(own.id)));
      res = await this.#kc.call('POST', '/users', body);
    }
    const id = res.status === 201 ? res.headers.get('location')?.split('/').at(-1) : undefined;
    if (!id) throw this.#kc.fail('POST /users', res.status);
    return id;
  }

  /** Нууц үгээ (`mfa` бол баталгаажуулах аппаа ч) тохируулах холбоосыг имэйлээр. Бүртгэл байхгүй бол `false`. */
  async sendLink(id: string, mfa: boolean): Promise<boolean> {
    const q = new URLSearchParams({
      lifespan: String(LINK_TTL_H * 3600),
      client_id: this.o.webClientId,
      redirect_uri: `${this.o.webUrl}/`,
    });
    const res = await this.#kc.call('PUT', `${user(id)}/execute-actions-email?${q.toString()}`, mfa ? [PASSWORD, TOTP] : [PASSWORD], EMAIL_TIMEOUT_MS);
    return this.#kc.done('PUT execute-actions-email', res);
  }

  /** Хоёр шатлалт асаалттай эсэх. Бүртгэл байхгүй бол `null`. */
  async mfa(id: string): Promise<boolean | null> {
    const res = await this.#kc.call('GET', `${user(id)}/credentials`);
    return res.status === 404 ? null : (await this.#kc.json(res, Credentials)).some((c) => c.type === 'otp');
  }

  /** Асаагаагүй бол заавал тохируулуулна. Нээлттэй session-ийг дуусгана: эс бөгөөс шинэ эрхээ хоёр шатлалтгүй ашиглана. */
  async requireMfa(id: string): Promise<void> {
    if ((await this.mfa(id)) !== false) return;
    if (await this.#merge(id, (u) => ({ requiredActions: [...new Set([...(u.requiredActions ?? []), TOTP])] }))) await this.#logout(id);
  }

  /** Утсаа гээсэн: хуучин баталгаажуулах аппыг салгаж, session-ийг дуусгана. `again` — дараагийн нэвтрэлтэд дахин заавал. */
  async resetMfa(id: string, again: boolean): Promise<boolean> {
    // Эхлээд шинийг шаардана: дундаас нь тасарвал хамгаалалтгүй бүртгэл үлдэхгүй.
    if (again && !(await this.#merge(id, (u) => ({ requiredActions: [...new Set([...(u.requiredActions ?? []), TOTP])] })))) return false;
    const res = await this.#kc.call('GET', `${user(id)}/credentials`);
    if (res.status === 404) return false;
    for (const c of await this.#kc.json(res, Credentials)) {
      if (c.type === 'otp') this.#kc.done('DELETE credential', await this.#kc.call('DELETE', `${user(id)}/credentials/${encodeURIComponent(c.id)}`));
    }
    return this.#logout(id);
  }

  /** Нээлттэй session-ууд. Бүртгэл байхгүй бол хоосон. */
  async sessions(id: string): Promise<IdpSession[]> {
    const res = await this.#kc.call('GET', `${user(id)}/sessions`);
    return res.status === 404 ? [] : this.#kc.json(res, Sessions);
  }
  /** Дуудагч эзнийг нь шалгасан байх ёстой: Keycloak энэ realm-ийн аль ч session-ийг хаана. Аль хэдийн дууссан бол `false`. */
  async endSession(sessionId: string): Promise<boolean> {
    return this.#kc.done('DELETE /sessions/{id}', await this.#kc.call('DELETE', `/sessions/${encodeURIComponent(sessionId)}`));
  }

  async enable(id: string): Promise<boolean> {
    return this.#merge(id, () => ({ enabled: true }));
  }

  // Доорх хоёр санд эрх хаагдсаны ДАРАА: guard `users.status`-ийг хүсэлт бүрд шалгадаг тул Keycloak түр унасан ч хүрэхгүй.
  async disableQuietly(id: string): Promise<void> {
    await this.#quietly(async () => {
      await this.#merge(id, () => ({ enabled: false }));
      await this.#logout(id);
    });
  }
  async removeQuietly(id: string): Promise<void> {
    await this.#quietly(async () => {
      this.#kc.done('DELETE /users/{id}', await this.#kc.call('DELETE', user(id)));
    });
  }

  async #logout(id: string): Promise<boolean> {
    return this.#kc.done('POST logout', await this.#kc.call('POST', `${user(id)}/logout`));
  }
  // Keycloak PUT дутуу талбарыг хоослож болзошгүй: уншсан бүтнээр нь буцааж бичнэ.
  async #merge(id: string, change: (u: z.infer<typeof Rep>) => object): Promise<boolean> {
    const res = await this.#kc.call('GET', user(id));
    if (res.status === 404) return false;
    const u = await this.#kc.json(res, Rep);
    return this.#kc.done('PUT /users/{id}', await this.#kc.call('PUT', user(id), { ...u, ...change(u) }));
  }
  async #quietly(work: () => Promise<void>): Promise<void> {
    if (!this.#kc.enabled) return;
    try {
      await work();
    } catch {
      this.#log.warn('Хэрэглэгчийн бүртгэлийг Keycloak-д хааж чадсангүй; санд хаагдсан');
    }
  }
}

const user = (id: string): string => `/users/${encodeURIComponent(id)}`;
