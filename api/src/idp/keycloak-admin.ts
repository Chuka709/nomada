import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { z } from 'zod';

// Нэг realm-ийн Keycloak Admin REST: service account-ийн token, timeout, алдааны хариу. Гадны дуудлага: withTenant()-ийн
// дотор хэзээ ч дуудахгүй.

export interface KeycloakAdminOptions {
  issuer: string | undefined;
  clientId: string;
  /** Нууц — хэвлэхгүй. Хоосон бол realm-ийн удирдлага хаалттай (503). */
  clientSecret: string | undefined;
  timeoutMs: number;
  offMessage: string;
}
class IdpError extends Error {}
const Token = z.object({ access_token: z.string().min(1), expires_in: z.number() });

export class KeycloakAdmin {
  readonly #log = new Logger('KeycloakAdmin');
  readonly #issuer: string | undefined;
  readonly #admin: string;
  #token: { value: string; until: number } | null = null;
  #pending: Promise<string> | null = null;

  constructor(private readonly options: KeycloakAdminOptions) {
    this.#issuer = options.clientSecret ? options.issuer : undefined;
    this.#admin = (this.#issuer ?? '').replace(/\/realms\/([^/]+)$/, '/admin/realms/$1');
  }

  get enabled(): boolean {
    return this.#issuer !== undefined;
  }

  done(what: string, res: Response): boolean {
    if (res.ok) return true;
    if (res.status === 404) return false;
    throw this.fail(what, res.status);
  }
  async json<T extends z.ZodType>(res: Response, schema: T): Promise<z.infer<T>> {
    if (!res.ok) throw this.fail('GET', res.status);
    const r = schema.safeParse(await res.json().catch(() => null));
    if (!r.success) throw this.fail('хариуны хэлбэр', res.status);
    return r.data;
  }
  /** Хариуны биеийг бичихгүй: нэр, утас агуулж болно. */
  fail(what: string, status: number): ServiceUnavailableException {
    this.#log.error(`Keycloak: ${what} → ${String(status)}`);
    return unavailable();
  }

  async call(method: string, path: string, body?: object, timeoutMs = this.options.timeoutMs): Promise<Response> {
    if (!this.#issuer) throw new ServiceUnavailableException(this.options.offMessage);
    try {
      let res = await this.#send(method, path, body, timeoutMs);
      if (res.status === 401) {
        // Keycloak дахин ачаалсан, түлхүүр солигдсон: нэг удаа шинэ token-оор.
        this.#token = null;
        res = await this.#send(method, path, body, timeoutMs);
      }
      return res;
    } catch (err) {
      this.#log.error(`Keycloak хариу өгсөнгүй: ${method} (${err instanceof Error ? err.name : 'алдаа'})`);
      throw unavailable();
    }
  }
  async #send(method: string, path: string, body: object | undefined, timeoutMs: number): Promise<Response> {
    const headers: Record<string, string> = { authorization: `Bearer ${await this.#accessToken()}` };
    if (body) headers['content-type'] = 'application/json';
    return fetch(`${this.#admin}${path}`, {
      method,
      headers,
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(timeoutMs),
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
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret ?? '',
      }),
      redirect: 'error',
      signal: AbortSignal.timeout(this.options.timeoutMs),
    });
    if (!res.ok) throw new IdpError(`token ${String(res.status)}`);
    const t = Token.parse(await res.json());
    this.#token = { value: t.access_token, until: Date.now() + (t.expires_in - 30) * 1000 };
    return t.access_token;
  }
}

const unavailable = (): ServiceUnavailableException =>
  new ServiceUnavailableException('Нэвтрэлтийн үйлчилгээ түр ажиллахгүй байна');
