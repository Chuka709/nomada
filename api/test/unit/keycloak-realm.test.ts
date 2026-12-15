// infra/local/keycloak/gps-realm.json нь seed-тэй нийцнэ: Keycloak-ийн хэрэглэгчийн ID = users.idp_subject,
// tenant_id attribute = хэрэглэгчийн tenant. Зөрвөл local-д нэвтрэхэд 403 гарна.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildSeed } from '../../src/seed/data';

interface Mapper {
  protocolMapper: string;
  config: Record<string, string>;
}
interface Realm {
  clients: { clientId: string; publicClient: boolean; directAccessGrantsEnabled?: boolean; protocolMappers: Mapper[] }[];
  users: { id: string; username: string; email: string; attributes: { tenant_id: string[] } }[];
  components: Record<string, { config: Record<string, string[]> }[]>;
}

const realm = JSON.parse(
  readFileSync(join(__dirname, '../../../infra/local/keycloak/gps-realm.json'), 'utf8'),
) as Realm;

describe('Keycloak local realm', () => {
  it('demo хэрэглэгчид seed-ийн хэрэглэгчидтэй яг таарна', () => {
    const fromSeed = buildSeed()
      .flatMap((t) => t.users.map((u) => ({ id: u.idpSubject, email: u.email, tenant: t.tenant.id })))
      .sort((a, b) => a.email.localeCompare(b.email));
    const fromRealm = realm.users
      .map((u) => ({ id: u.id, email: u.email, tenant: u.attributes.tenant_id.join(',') }))
      .sort((a, b) => a.email.localeCompare(b.email));
    expect(fromRealm).toEqual(fromSeed);
    for (const u of realm.users) expect(u.username).toBe(u.email);
  });

  it('client бүр token-д gps-api audience ба tenant_id claim нэмнэ', () => {
    for (const c of realm.clients) {
      const aud = c.protocolMappers.find((m) => m.protocolMapper === 'oidc-audience-mapper');
      expect(aud?.config['included.custom.audience'], c.clientId).toBe('gps-api');
      const tenant = c.protocolMappers.find((m) => m.config['user.attribute'] === 'tenant_id');
      expect(tenant?.config['claim.name'], c.clientId).toBe('tenant_id');
      expect(tenant?.config['access.token.claim'], c.clientId).toBe('true');
    }
  });

  it('вэб client нь нууц үгээр шууд token авахгүй; tenant_id-ийг хэрэглэгч өөрөө засахгүй', () => {
    const web = realm.clients.find((c) => c.clientId === 'gps-web');
    expect(web?.directAccessGrantsEnabled).toBe(false);
    const profileJson = realm.components['org.keycloak.userprofile.UserProfileProvider']?.[0]?.config[
      'kc.user.profile.config'
    ]?.[0];
    const profile = JSON.parse(profileJson ?? '{}') as {
      attributes: { name: string; permissions: { edit: string[] } }[];
    };
    expect(profile.attributes.find((a) => a.name === 'tenant_id')?.permissions.edit).toEqual(['admin']);
  });
});
