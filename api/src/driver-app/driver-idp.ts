import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { KeycloakAdmin } from '../idp/keycloak-admin';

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

const Users = z.array(z.object({ id: z.string(), attributes: z.record(z.string(), z.array(z.string())).optional() }));
const Lock = z.object({ disabled: z.boolean() });

@Injectable()
export class DriverIdp {
  readonly #log = new Logger('DriverIdp');
  readonly #kc: KeycloakAdmin;

  constructor(@Inject(ENV) env: Env) {
    this.#kc = new KeycloakAdmin({
      issuer: env.DRIVER_OIDC_ISSUER && (env.DRIVER_IDP_REALM_URL ?? env.DRIVER_OIDC_ISSUER),
      clientId: env.DRIVER_IDP_CLIENT_ID,
      clientSecret: env.DRIVER_IDP_CLIENT_SECRET,
      timeoutMs: env.DRIVER_IDP_TIMEOUT_MS,
      offMessage: 'Жолоочийн апп энэ серверт тохируулагдаагүй',
    });
  }

  /** Хэрэглэгч үүсгэж id-г буцаана. Өмнө нь үүсээд бүртгэгдэж амжаагүй энэ жолоочийнх байвал түүнийг авна. */
  async create(a: DriverAccount): Promise<string> {
    const res = await this.#kc.call('POST', '/users', this.#body(a));
    if (res.status === 201) {
      const id = res.headers.get('location')?.split('/').at(-1);
      if (!id) throw this.#kc.fail('POST /users', res.status);
      return id;
    }
    if (res.status !== 409) throw this.#kc.fail('POST /users', res.status);
    const found = await this.#kc.call('GET', `/users?exact=true&username=${encodeURIComponent(a.login)}`);
    const own = (await this.#kc.json(found, Users)).find((u) => u.attributes?.['driver_id']?.[0] === a.driverId);
    if (!own) throw new LoginTakenError();
    return (await this.update(own.id, a)) ? own.id : this.create(a);
  }

  /** Бүх талбарыг бичнэ. Хэрэглэгч байхгүй бол `false`. */
  async update(id: string, a: DriverAccount): Promise<boolean> {
    const res = await this.#kc.call('PUT', this.#user(id), this.#body(a));
    if (res.status === 409) throw new LoginTakenError();
    return this.#kc.done('PUT /users/{id}', res);
  }

  async setPin(id: string, pin: string): Promise<boolean> {
    const body = { type: 'password', value: pin, temporary: false };
    return this.#kc.done('PUT reset-password', await this.#kc.call('PUT', `${this.#user(id)}/reset-password`, body));
  }

  /** Бүх session дуусна: refresh token тэр даруй хүчингүй, access token 5 минут хүртэл амьдарна. */
  async logout(id: string): Promise<boolean> {
    return this.#kc.done('POST logout', await this.#kc.call('POST', `${this.#user(id)}/logout`));
  }

  async locked(id: string): Promise<boolean> {
    return (await this.#kc.json(await this.#kc.call('GET', this.#lock(id)), Lock)).disabled;
  }
  async unlock(id: string): Promise<boolean> {
    return this.#kc.done('DELETE brute-force', await this.#kc.call('DELETE', this.#lock(id)));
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
      this.#kc.done('DELETE /users/{id}', await this.#kc.call('DELETE', this.#user(id)));
    });
  }

  async #quietly(work: () => Promise<void>): Promise<void> {
    if (!this.#kc.enabled) return;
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
}
