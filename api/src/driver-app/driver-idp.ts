import { Inject, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';

// Жолоочийн realm-ийн (`nomada-drivers`, ADR-0022) хэрэглэгчийн удирдлага: Keycloak Admin REST. Service account нь зөвхөн
// энэ realm-ийн хэрэглэгчид хүрнэ. Гадны дуудлага: withTenant()-ийн дотор хэзээ ч дуудахгүй.

export interface DriverAccount {
  login: string;
  name: string;
  tenantId: string;
  driverId: string;
  enabled: boolean;
}

/** Нэвтрэх нэр өөр хүнийх. */
export class LoginTakenError extends Error {}
class IdpError extends Error {}

const Token = z.object({ access_token: z.string().min(1), expires_in: z.number() });
const Users = z.array(z.object({ id: z.string(), attributes: z.record(z.string(), z.array(z.string())).optional() }));
const Lock = z.object({ disabled: z.boolean() });

@Injectable()
export class DriverIdp {
  readonly #log = new Logger('DriverIdp');
  readonly #issuer: string | undefined;
  readonly #admin: string;
  #token: { value: string; until: number } | null = null;
  #pending: Promise<string> | null = null;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.#issuer = env.DRIVER_IDP_CLIENT_SECRET ? env.DRIVER_OIDC_ISSUER : undefined;
    this.#admin = (this.#issuer ?? '').replace(/\/realms\/([^/]+)$/, '/admin/realms/$1');
  }

  /** Хэрэглэгч үүсгэж id-г буцаана. Өмнө нь үүсээд бүртгэгдэж амжаагүй энэ жолоочийнх байвал түүнийг авна. */
  async create(a: DriverAccount): Promise<string> {
    const res = await this.#call('POST', '/users', this.#body(a));
    if (res.status === 201) {
      const id = res.headers.get('location')?.split('/').at(-1);
      if (!id) throw this.#fail('POST /users', res.status);
      return id;
    }
    if (res.status !== 409) throw this.#fail('POST /users', res.status);
    const found = await this.#call('GET', `/users?exact=true&username=${encodeURIComponent(a.login)}`);
    const own = (await this.#json(found, Users)).find((u) => u.attributes?.['driver_id']?.[0] === a.driverId);
    if (!own) throw new LoginTakenError();
    return (await this.update(own.id, a)) ? own.id : this.create(a);
  }

  /** Бүх талбарыг бичнэ. Хэрэглэгч байхгүй бол `false`. */
  async update(id: string, a: DriverAccount): Promise<boolean> {
    const res = await this.#call('PUT', this.#user(id), this.#body(a));
    if (res.status === 409) throw new LoginTakenError();
    return this.#done('PUT /users/{id}', res);
  }

  async setPin(id: string, pin: string): Promise<boolean> {
    const body = { type: 'password', value: pin, temporary: false };
    return this.#done('PUT reset-password', await this.#call('PUT', `${this.#user(id)}/reset-password`, body));
  }

  /** Бүх session дуусна: refresh token тэр даруй хүчингүй, access token 5 минут хүртэл амьдарна. */
  async logout(id: string): Promise<boolean> {
    return this.#done('POST logout', await this.#call('POST', `${this.#user(id)}/logout`));
  }

  async locked(id: string): Promise<boolean> {
    return (await this.#json(await this.#call('GET', this.#lock(id)), Lock)).disabled;
  }
  async unlock(id: string): Promise<boolean> {
    return this.#done('DELETE brute-force', await this.#call('DELETE', this.#lock(id)));
  }

  // Доорх хоёр санд эрх хаагдсаны ДАРАА: guard `users.status`-ийг хүсэлт бүрд шалгадаг тул Keycloak түр унасан ч жолооч
  // API-д хүрэхгүй. Дахин эрх нээхэд хуучин PIN, session хүчингүй болдог.
  async closeQuietly(id: string): Promise<void> {
    await this.#quietly(async () => {
      await this.logout(id);
      await this.setPin(id, crypto.randomUUID());
    });
  }
  async removeQuietly(id: string): Promise<void> {
    await this.#quietly(async () => {
      this.#done('DELETE /users/{id}', await this.#call('DELETE', this.#user(id)));
    });
  }

  async #quietly(work: () => Promise<void>): Promise<void> {
    if (!this.#issuer) return;
    try {
      await work();
    } catch {
      this.#log.warn('Жолоочийн бүртгэлийг Keycloak-д хааж чадсангүй; санд хаагдсан');
    }
  }

  #user(id: string): string {
    return `/users/${encodeURIComponent(id)}`;
  }
  #lock(id: string): string {
    return `/attack-detection/brute-force/users/${encodeURIComponent(id)}`;
  }
  #body(a: DriverAccount): object {
    return {
      username: a.login,
      enabled: a.enabled,
      firstName: a.name.slice(0, 255),
      attributes: { tenant_id: [a.tenantId], driver_id: [a.driverId] },
    };
  }

  #done(what: string, res: Response): boolean {
    if (res.ok) return true;
    if (res.status === 404) return false;
    throw this.#fail(what, res.status);
  }
  async #json<T extends z.ZodType>(res: Response, schema: T): Promise<z.infer<T>> {
    if (!res.ok) throw this.#fail('GET', res.status);
    const r = schema.safeParse(await res.json().catch(() => null));
    if (!r.success) throw this.#fail('хариуны хэлбэр', res.status);
    return r.data;
  }
  /** Хариуны биеийг бичихгүй: нэр, утас агуулж болно. */
  #fail(what: string, status: number): ServiceUnavailableException {
    this.#log.error(`Keycloak: ${what} → ${String(status)}`);
    return unavailable();
  }

  async #call(method: string, path: string, body?: object): Promise<Response> {
    if (!this.#issuer) throw new ServiceUnavailableException('Жолоочийн апп энэ серверт тохируулагдаагүй');
    try {
      let res = await this.#send(method, path, body);
      if (res.status === 401) {
        // Keycloak дахин ачаалсан, түлхүүр солигдсон: нэг удаа шинэ token-оор.
        this.#token = null;
        res = await this.#send(method, path, body);
      }
      return res;
    } catch (err) {
      this.#log.error(`Keycloak хариу өгсөнгүй: ${method} (${err instanceof Error ? err.name : 'алдаа'})`);
      throw unavailable();
    }
  }
  async #send(method: string, path: string, body?: object): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${await this.#accessToken()}` };
    if (body) headers['content-type'] = 'application/json';
    return fetch(`${this.#admin}${path}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(this.env.DRIVER_IDP_TIMEOUT_MS),
    });
  }
  async #accessToken(): Promise<string> {
    if (this.#token && this.#token.until > Date.now()) return this.#token.value;
    this.#pending ??= this.#fetchToken().finally(() => {
      this.#pending = null;
    });
    return this.#pending;
  }
  async #fetchToken(): Promise<string> {
    const res = await fetch(`${this.#issuer ?? ''}/protocol/openid-connect/token`, {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.env.DRIVER_IDP_CLIENT_ID,
        client_secret: this.env.DRIVER_IDP_CLIENT_SECRET ?? '',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(this.env.DRIVER_IDP_TIMEOUT_MS),
    });
    if (!res.ok) throw new IdpError(`token ${String(res.status)}`);
    const t = Token.parse(await res.json());
    this.#token = { value: t.access_token, until: Date.now() + (t.expires_in - 30) * 1000 };
    return t.access_token;
  }
}

const unavailable = (): ServiceUnavailableException =>
  new ServiceUnavailableException('Нэвтрэлтийн үйлчилгээ түр ажиллахгүй байна');
