// Жолооч, суурилуулагч, ажилтны (`user`) realm-ийн Keycloak Admin REST-ийн хэрэглэдэг хэсэг, санах ойд. Бодит Keycloak-той тохирохыг local-д шалгасан.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface IdpUser {
  id: string;
  username: string;
  enabled: boolean;
  attributes: Record<string, string[]>;
  pin?: string;
  logouts: number;
  locked: boolean;
  requiredActions?: string[];
  /** Баталгаажуулах апп холбосон. */
  otp?: boolean;
  /** Имэйлээр илгээсэн холбоос бүрийн үйлдлүүд. */
  links?: string[][];
}
export interface IdpOpenSession {
  id: string;
  userId: string;
  ipAddress: string;
  start: number;
  lastAccess: number;
}
export interface FakeIdp {
  env: Record<string, string>;
  users: Map<string, IdpUser>;
  /** Нээлттэй session, хэрэглэгчээс хамаарахгүй. */
  sessions: Map<string, IdpOpenSession>;
  /** true — бүх дуудлага 500. */
  down: boolean;
  /** true — зөвхөн имэйл илгээлт 500 (SMTP унасан). */
  mailDown: boolean;
  /** PIN тавихын яг өмнө ажиллана: зэрэг ирсэн үйлдлийг дуурайна. */
  beforePin: (() => Promise<void>) | null;
  close(): Promise<void>;
}

export async function startFakeIdp(kind: 'driver' | 'installer' | 'user' = 'driver'): Promise<FakeIdp> {
  const users = new Map<string, IdpUser>();
  const sessions = new Map<string, IdpOpenSession>();
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c: Buffer) => (raw += c.toString()));
    req.on('end', () => {
      void handle(req.method ?? '', new URL(req.url ?? '/', 'http://x'), raw, req.headers.authorization).then(([status, body, headers]) => {
        res.writeHead(status, { 'content-type': 'application/json', ...headers });
        res.end(body === undefined ? undefined : JSON.stringify(body));
      });
    });
  });
  type Reply = [number, unknown?, Record<string, string>?];
  const taken = (name: string, id?: string) => [...users.values()].some((u) => u.username === name && u.id !== id);

  const hooked = async (): Promise<void> => {
    const hook = idp.beforePin;
    idp.beforePin = null;
    await hook?.();
  };

  async function handle(method: string, url: URL, raw: string, auth?: string): Promise<Reply> {
    if (idp.down) return [500];
    const path = url.pathname;
    if (path.endsWith('/token')) {
      return new URLSearchParams(raw).get('client_secret') === 'idp_test_secret' ? [200, { access_token: 't', expires_in: 300 }] : [401];
    }
    if (auth !== 'Bearer t') return [401];
    const body = (raw ? JSON.parse(raw) : {}) as Partial<IdpUser> & { value?: string; credentials?: { value: string }[] };
    const parts = path.split('/').slice(4);
    if (parts[0] === 'users' && parts.length === 1) {
      if (method === 'GET') return [200, [...users.values()].filter((u) => u.username === url.searchParams.get('username'))];
      if (taken(body.username ?? '')) return [409];
      if (body.credentials) await hooked();
      const id = randomUUID();
      users.set(id, { id, username: body.username ?? '', enabled: body.enabled ?? false, attributes: body.attributes ?? {}, requiredActions: body.requiredActions ?? [], logouts: 0, locked: false, ...(body.credentials?.[0] ? { pin: body.credentials[0].value } : {}) });
      return [201, undefined, { location: `${path}/${id}` }];
    }
    if (parts[0] === 'sessions') return [sessions.delete(parts[1] ?? '') ? 204 : 404];
    if (parts[2] === 'sessions') return [200, [...sessions.values()].filter((s) => s.userId === parts[1])];
    const u = users.get((parts[0] === 'users' ? parts[1] : parts[3]) ?? '');
    if (!u) return [404];
    if (parts[0] === 'attack-detection') {
      if (method === 'GET') return [200, { disabled: u.locked }];
      u.locked = false;
      return [204];
    }
    if (parts[2] === 'reset-password') {
      await hooked();
      u.pin = body.value ?? '';
      return [204];
    }
    if (parts[2] === 'execute-actions-email') {
      if (idp.mailDown) return [500];
      (u.links ??= []).push(JSON.parse(raw) as string[]);
      return [204];
    }
    if (parts[2] === 'credentials') {
      if (method === 'DELETE') u.otp = false;
      return method === 'DELETE' ? [204] : [200, [{ id: 'p', type: 'password' }, ...(u.otp ? [{ id: 'o', type: 'otp' }] : [])]];
    }
    if (method === 'GET') return [200, u];
    if (parts[2] === 'logout') {
      u.logouts += 1;
      return [204];
    }
    if (method === 'DELETE') {
      users.delete(u.id);
      return [204];
    }
    if (taken(body.username ?? '', u.id)) return [409];
    Object.assign(u, body);
    return [204];
  }

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const names = {
    driver: ['DRIVER_OIDC_ISSUER', 'DRIVER_IDP_CLIENT_SECRET'],
    installer: ['INSTALLER_OIDC_ISSUER', 'INSTALLER_IDP_CLIENT_SECRET'],
    user: ['USER_IDP_REALM_URL', 'USER_IDP_CLIENT_SECRET'],
  } as const;
  const idp: FakeIdp = {
    env: {
      [names[kind][0]]:
        `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/realms/nomada-${kind}s`,
      [names[kind][1]]: 'idp_test_secret',
    },
    users,
    sessions,
    down: false,
    mailDown: false,
    beforePin: null,
    async close() {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
    },
  };
  return idp;
}
