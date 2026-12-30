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
interface Client {
  clientId: string;
  publicClient: boolean;
  directAccessGrantsEnabled?: boolean;
  standardFlowEnabled?: boolean;
  fullScopeAllowed?: boolean;
  protocolMappers: Mapper[];
}
interface User {
  id: string;
  username: string;
  email: string;
  serviceAccountClientId?: string;
  clientRoles?: Record<string, string[]>;
  attributes: { tenant_id: string[] };
}
interface Realm {
  clients: Client[];
  users: User[];
  requiredActions: { alias: string; enabled: boolean }[];
  resetPasswordAllowed: boolean;
  components: Record<string, { config: Record<string, string[]> }[]>;
}

const realm = JSON.parse(
  readFileSync(join(__dirname, '../../../infra/local/keycloak/gps-realm.json'), 'utf8'),
) as Realm;

// Урилга илгээдэг service account (M09): хүн биш, gps-api-ийн token авахгүй.
const PROVISIONER = 'nomada-provisioner';
// Нэвтрэлтийн түүх уншдаг (M09).
const EVENTS = 'nomada-login-events';
const people = realm.users.filter((u) => u.serviceAccountClientId === undefined);

describe('Keycloak local realm', () => {
  it('demo хэрэглэгчид seed-ийн хэрэглэгчидтэй яг таарна', () => {
    const fromSeed = buildSeed()
      .flatMap((t) => t.users.map((u) => ({ id: u.idpSubject, email: u.email, tenant: t.tenant.id })))
      .sort((a, b) => a.email.localeCompare(b.email));
    const fromRealm = people
      .map((u) => ({ id: u.id, email: u.email, tenant: u.attributes.tenant_id.join(',') }))
      .sort((a, b) => a.email.localeCompare(b.email));
    expect(fromRealm).toEqual(fromSeed);
    for (const u of people) expect(u.username).toBe(u.email);
  });

  it('client бүр token-д gps-api audience ба tenant_id claim нэмнэ', () => {
    for (const c of realm.clients.filter((x) => ![PROVISIONER, EVENTS].includes(x.clientId))) {
      const aud = c.protocolMappers.find((m) => m.protocolMapper === 'oidc-audience-mapper');
      expect(aud?.config['included.custom.audience'], c.clientId).toBe('gps-api');
      const tenant = c.protocolMappers.find((m) => m.config['user.attribute'] === 'tenant_id');
      expect(tenant?.config['claim.name'], c.clientId).toBe('tenant_id');
      expect(tenant?.config['access.token.claim'], c.clientId).toBe('true');
    }
  });

  it('service account бүр ганц ажлынхаа эрхтэй, нэвтрэх урсгалгүй', () => {
    for (const id of [PROVISIONER, EVENTS]) {
      const c = realm.clients.find((x) => x.clientId === id);
      expect(c).toMatchObject({ publicClient: false, standardFlowEnabled: false, directAccessGrantsEnabled: false, fullScopeAllowed: false });
    }
    const accounts = realm.users.filter((u) => u.serviceAccountClientId !== undefined);
    expect(accounts.map((u) => [u.serviceAccountClientId, u.clientRoles])).toEqual([
      [PROVISIONER, { 'realm-management': ['manage-users', 'view-users', 'query-users'] }],
      [EVENTS, { 'realm-management': ['view-events'] }],
    ]);
  });

  it('нэвтрэлтийн үйл явдлыг долоо хоног хадгална', () => {
    expect(realm).toMatchObject({ eventsEnabled: true, eventsExpiration: 604_800, enabledEventTypes: ['LOGIN', 'LOGIN_ERROR'] });
  });

  it('жолооч, суурилуулагчийн realm мөн адил; түүх уншигч зөвхөн `view-events`', () => {
    for (const name of ['nomada-drivers', 'nomada-installers']) {
      const r = JSON.parse(readFileSync(join(__dirname, `../../../infra/local/keycloak/${name}-realm.json`), 'utf8')) as Realm;
      expect(r, name).toMatchObject({ eventsEnabled: true, eventsExpiration: 604_800, enabledEventTypes: ['LOGIN', 'LOGIN_ERROR'] });
      expect(r.clients.find((c) => c.clientId === EVENTS), name).toMatchObject({ publicClient: false, standardFlowEnabled: false, directAccessGrantsEnabled: false, fullScopeAllowed: false });
      expect(r.users.find((u) => u.serviceAccountClientId === EVENTS)?.clientRoles, name).toEqual({ 'realm-management': ['view-events'] });
    }
  });

  it('манай ажилтны realm: вэбээр кодгүй нэвтрэхгүй; кодгүй token зөвхөн local CLI-д', () => {
    const r = JSON.parse(readFileSync(join(__dirname, '../../../infra/local/keycloak/nomada-staff-realm.json'), 'utf8')) as {
      browserFlow: string;
      otpPolicyAlgorithm: string;
      authenticationFlows: { id?: string; alias: string; authenticationExecutions: { authenticator?: string; flowAlias?: string; requirement: string }[] }[];
      clients: { clientId: string; directAccessGrantsEnabled: boolean; authenticationFlowBindingOverrides?: Record<string, string> }[];
    };
    const steps = (alias: string) =>
      r.authenticationFlows.find((f) => f.alias === alias)?.authenticationExecutions.map((e) => `${e.authenticator ?? e.flowAlias ?? ''}:${e.requirement}`);
    expect(steps(r.browserFlow)).toEqual(['auth-cookie:ALTERNATIVE', 'nomada staff forms:ALTERNATIVE']);
    expect(steps('nomada staff forms')).toEqual(['auth-username-password-form:REQUIRED', 'auth-otp-form:REQUIRED']);
    // Google Authenticator зэрэг олон апп SHA-256-г үл тоож, буруу код гаргана.
    expect(r.otpPolicyAlgorithm).toBe('HmacSHA1');
    const cli = r.authenticationFlows.find((f) => f.alias === 'nomada staff dev cli')?.id;
    expect(r.clients.map((c) => [c.clientId, c.directAccessGrantsEnabled, c.authenticationFlowBindingOverrides])).toEqual([
      ['gps-admin', false, undefined],
      ['gps-admin-dev-cli', true, { direct_grant: cli }],
    ]);
  });

  it('хэрэглэгч баталгаажуулах аппаа өөрөө салгахгүй; нууц үгээ имэйлээр сэргээнэ', () => {
    expect(realm.requiredActions.find((a) => a.alias === 'delete_credential')?.enabled).toBe(false);
    expect(realm.requiredActions.find((a) => a.alias === 'CONFIGURE_TOTP')?.enabled).toBe(true);
    expect(realm.resetPasswordAllowed).toBe(true);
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
