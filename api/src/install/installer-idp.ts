import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import { ENV } from '../config/config.module';
import type { Env } from '../config/env';
import { KeycloakAdmin } from '../idp/keycloak-admin';

// Суурилуулагчийн realm (`nomada-installers`, ADR-0023): нэвтрэх нэр нь утас, байгууллагын мэдээлэлгүй.

const Users = z.array(z.object({ id: z.string() }));

@Injectable()
export class InstallerIdp {
  readonly #log = new Logger('InstallerIdp');
  readonly #kc: KeycloakAdmin;

  constructor(@Inject(ENV) env: Env) {
    this.#kc = new KeycloakAdmin({
      issuer: env.INSTALLER_OIDC_ISSUER,
      clientId: env.INSTALLER_IDP_CLIENT_ID,
      clientSecret: env.INSTALLER_IDP_CLIENT_SECRET,
      timeoutMs: env.DRIVER_IDP_TIMEOUT_MS,
      offMessage: 'Суурилуулагчийн горим энэ серверт тохируулагдаагүй',
    });
  }

  /** Өмнөх бүртгэлийг (session, түгжээтэй нь) устгаж, шинийг PIN-тэй нь үүсгэнэ. Шинэ `sub` буцаана. */
  async replace(login: string, pin: string): Promise<string> {
    const found = await this.#kc.call('GET', `/users?exact=true&username=${encodeURIComponent(login)}`);
    for (const u of await this.#kc.json(found, Users)) await this.#remove(u.id);
    const res = await this.#kc.call('POST', '/users', {
      username: login,
      enabled: true,
      credentials: [{ type: 'password', value: pin, temporary: false }],
    });
    const id = res.status === 201 ? res.headers.get('location')?.split('/').at(-1) : undefined;
    if (!id) throw this.#kc.fail('POST /users', res.status);
    return id;
  }

  /** Санд холбогдоогүй бүртгэл: үлдсэн ч API-д орохгүй, дараагийн холбоос солино. */
  async removeQuietly(id: string): Promise<void> {
    try {
      await this.#remove(id);
    } catch {
      this.#log.warn('Ашиглагдаагүй бүртгэлийг Keycloak-оос устгаж чадсангүй');
    }
  }

  async #remove(id: string): Promise<void> {
    this.#kc.done('DELETE /users/{id}', await this.#kc.call('DELETE', `/users/${encodeURIComponent(id)}`));
  }
}
