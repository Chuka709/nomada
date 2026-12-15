import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWK, SignJWT, UnsecuredJWT } from 'jose';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  InvalidTokenError,
  MAX_TOKEN_LENGTH,
  TokenVerifier,
  TokenVerifierUnavailableError,
} from '../../src/auth/token-verifier';

const ISS = 'http://localhost:8180/realms/gps';
const TENANT = '019b76e9-ea40-7ea1-8569-05cf5691a602';
const opts = { issuer: ISS, audience: 'gps-api', jwksUrl: 'http://unused', jwksTimeoutMs: 300, clockToleranceSec: 5 };

type Key = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];
let key: Key;
let otherKey: Key;
let verifier: TokenVerifier;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk: JWK = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
  verifier = new TokenVerifier(opts, createLocalJWKSet({ keys: [jwk] }));
});

interface Over {
  claims?: Record<string, unknown>;
  iss?: string;
  aud?: string | string[];
  exp?: number | string;
  signer?: Key;
  kid?: string;
}
const sign = ({ claims = {}, iss = ISS, aud = 'gps-api', exp = '5m', signer, kid = 'k1' }: Over = {}) =>
  new SignJWT({ typ: 'Bearer', tenant_id: TENANT, ...claims })
    .setProtectedHeader({ alg: 'RS256', kid })
    .setSubject('019b76f1-8b67-7a22-b92c-b0c7f4610b41')
    .setIssuer(iss)
    .setAudience(aud)
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(signer ?? key);

const rejects = (token: Promise<string> | string) =>
  expect(Promise.resolve(token).then((t) => verifier.verify(t))).rejects.toBeInstanceOf(InvalidTokenError);

describe('TokenVerifier', () => {
  it('зөв token → sub, tenant_id (Keycloak шиг aud массив ч болно)', async () => {
    expect(await verifier.verify(await sign())).toEqual({
      sub: '019b76f1-8b67-7a22-b92c-b0c7f4610b41',
      tenantId: TENANT,
    });
    expect((await verifier.verify(await sign({ aud: ['account', 'gps-api'] }))).tenantId).toBe(TENANT);
  });

  it('гарын үсэг, iss, aud, хугацаа буруу бол татгалзана', async () => {
    await rejects(sign({ signer: otherKey }));
    await rejects(sign({ signer: otherKey, kid: 'unknown' }));
    await rejects(sign({ iss: 'http://localhost:8180/realms/other' }));
    await rejects(sign({ aud: 'gps-web' }));
    await rejects(sign({ exp: Math.floor(Date.now() / 1000) - 60 }));
    const t = await sign();
    const [h, p] = t.split('.');
    await rejects(`${h ?? ''}.${p ?? ''}.AAAA`);
  });

  it('alg=none, HS256 (нийтийн түлхүүрийг нууц болгож) зөвшөөрөхгүй', async () => {
    const unsigned = new UnsecuredJWT({ typ: 'Bearer', tenant_id: TENANT, sub: 'x', aud: 'gps-api' })
      .setIssuer(ISS)
      .setIssuedAt()
      .setExpirationTime('5m')
      .encode();
    await rejects(unsigned);
    const hs = await new SignJWT({ typ: 'Bearer', tenant_id: TENANT })
      .setProtectedHeader({ alg: 'HS256', kid: 'k1' })
      .setSubject('x')
      .setIssuer(ISS)
      .setAudience('gps-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('a-shared-secret-that-is-long-enough-32b'));
    await rejects(hs);
  });

  it('claim: access token биш (typ), tenant_id алга/буруу, sub алга', async () => {
    await rejects(sign({ claims: { typ: 'ID' } }));
    await rejects(sign({ claims: { typ: 'Refresh' } }));
    await rejects(sign({ claims: { tenant_id: undefined } }));
    await rejects(sign({ claims: { tenant_id: 'not-a-uuid' } }));
    await rejects(sign({ claims: { tenant_id: ['019b76e9-ea40-7ea1-8569-05cf5691a602'] } }));
    await rejects(sign({ claims: { tenant_id: '019B76E9-EA40-7EA1-8569-05CF5691A602' } }));
    const noSub = await new SignJWT({ typ: 'Bearer', tenant_id: TENANT })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setIssuer(ISS)
      .setAudience('gps-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(key);
    await rejects(noSub);
  });

  it('хэт урт эсвэл хоосон token-ийг parse хийхгүй', async () => {
    await rejects('');
    await rejects('a'.repeat(MAX_TOKEN_LENGTH + 1));
  });
});

describe('TokenVerifier — алсын JWKS', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/500') {
        res.statusCode = 500;
        res.end();
      }
      // '/hang': хариу өгөхгүй — timeout шалгана.
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  it('JWKS хариу өгөхгүй бол timeout-оор 503 төрлийн алдаа (401 биш)', async () => {
    const v = new TokenVerifier({ ...opts, jwksUrl: `${base}/hang` });
    const started = Date.now();
    await expect(v.verify(await sign())).rejects.toBeInstanceOf(TokenVerifierUnavailableError);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it('JWKS 500 эсвэл хүрэхгүй бол 503 төрлийн алдаа', async () => {
    await expect(new TokenVerifier({ ...opts, jwksUrl: `${base}/500` }).verify(await sign())).rejects.toBeInstanceOf(
      TokenVerifierUnavailableError,
    );
    await expect(
      new TokenVerifier({ ...opts, jwksUrl: 'http://127.0.0.1:1/certs' }).verify(await sign()),
    ).rejects.toBeInstanceOf(TokenVerifierUnavailableError);
  });
});
