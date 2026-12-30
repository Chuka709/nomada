// Бүтэн апп (Nest + Fastify + PgBouncer/RLS + Valkey) ба тестийн JWKS: endpoint-ийн integration тестүүдэд.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { inject } from 'vitest';
import { AppModule } from '../../../src/app.module';
import { createHttpAdapter } from '../../../src/common/http-adapter';
import { ENV } from '../../../src/config/config.module';
import { loadEnv } from '../../../src/config/env';
import type { SeedUser } from '../../../src/seed/data';
import { withoutRepeats } from './repeated-queries';

const ISS = 'http://localhost:8180/realms/gps';
const DRIVER_ISS = 'http://localhost:8180/realms/nomada-drivers';
const INSTALLER_ISS = 'http://localhost:8180/realms/nomada-installers';
/** `driver: true` — жолоочийн, `installer: true` — суурилуулагчийн realm-ийн token (байгууллагагүй). */
export type TestUser = Pick<SeedUser, 'tenantId' | 'idpSubject'> & { driver?: true; installer?: true; sid?: string };
export const CENTRIFUGO_SECRET = 'int_test_centrifugo_secret';

export interface TestResponse {
  statusCode: number;
  json(): unknown;
  headers: Record<string, unknown>;
  rawPayload: Buffer;
}

/** Апп хүлээж авсан хүсэлт: аль хаяг бодитоор дуудагдсаныг тест өөрөө шалгана (bola). */
export interface TracedCall {
  /** `GET /v1/units/:unit_id` */
  route: string;
  url: string;
  status: number;
  /** Token-ий эзэн; токенгүй бол null. */
  sub: string | null;
}

export interface TestApp {
  trace: TracedCall[];
  post(
    url: string,
    user?: TestUser,
    body?: unknown,
    extra?: Record<string, string>,
  ): Promise<TestResponse>;
  delete(url: string, user?: TestUser, extra?: Record<string, string>): Promise<TestResponse>;
  patch(
    url: string,
    user: TestUser | undefined,
    body: unknown,
    extra?: Record<string, string>,
  ): Promise<TestResponse>;
  put(
    url: string,
    user: TestUser | undefined,
    body: unknown,
    extra?: Record<string, string>,
  ): Promise<TestResponse>;
  get(
    url: string,
    user?: TestUser,
    extra?: Record<string, string>,
  ): Promise<TestResponse>;
  close(): Promise<void>;
}

export async function startApp(env: Record<string, string> = {}): Promise<TestApp> {
  const pair = await generateKeyPair('RS256');
  const body = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] });
  const jwks: Server = createServer((_, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(body);
  });
  await new Promise<void>((resolve) => jwks.listen(0, '127.0.0.1', resolve));

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ENV)
    .useValue(
      loadEnv({
        DATABASE_URL: inject('appUrl'),
        VALKEY_URL: inject('valkeyUrl'),
        CLICKHOUSE_URL: inject('clickhouseUrl'),
        CLICKHOUSE_PASSWORD: 'gps_api_ch_local',
        S3_ENDPOINT: inject('s3Url'),
        S3_CREATE_BUCKET: 'true',
        OIDC_ISSUER: ISS,
        DRIVER_OIDC_ISSUER: DRIVER_ISS,
        DRIVER_OIDC_JWKS_URL: `http://127.0.0.1:${String((jwks.address() as AddressInfo).port)}/certs`,
        INSTALLER_OIDC_ISSUER: INSTALLER_ISS,
        INSTALLER_OIDC_JWKS_URL: `http://127.0.0.1:${String((jwks.address() as AddressInfo).port)}/certs`,
        CENTRIFUGO_TOKEN_HMAC_SECRET: CENTRIFUGO_SECRET,
        OIDC_JWKS_URL: `http://127.0.0.1:${String((jwks.address() as AddressInfo).port)}/certs`,
        // Local-д ажиллаж буй Centrifugo руу тестийн дохио явуулахгүй.
        CENTRIFUGO_API_URL: 'http://127.0.0.1:9',
        ...env,
      }),
    )
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(createHttpAdapter());
  await app.init();
  const fastify = app.getHttpAdapter().getInstance();
  const trace: TracedCall[] = [];
  fastify.addHook('onResponse', (req, reply, done) => {
    const claims = req.headers.authorization?.split('.')[1];
    trace.push({
      route: `${req.method} ${req.routeOptions.url ?? ''}`,
      url: req.url,
      status: reply.statusCode,
      sub: claims ? (JSON.parse(Buffer.from(claims, 'base64url').toString()) as { sub: string }).sub : null,
    });
    done();
  });
  await fastify.ready();

  const token = (u: TestUser) =>
    new SignJWT({ typ: 'Bearer', ...(u.installer ? {} : { tenant_id: u.tenantId }), ...(u.sid ? { sid: u.sid } : {}) })
      .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
      .setSubject(u.idpSubject)
      .setIssuer(
        u.driver
          ? (env['DRIVER_OIDC_ISSUER'] ?? DRIVER_ISS)
          : u.installer
            ? (env['INSTALLER_OIDC_ISSUER'] ?? INSTALLER_ISS)
            : ISS,
      )
      .setAudience(u.driver ? 'nomada-my-api' : u.installer ? 'nomada-install-api' : 'gps-api')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(pair.privateKey);

  return {
    trace,
    async get(url, user, extra) {
      const headers = { ...(user ? { authorization: `Bearer ${await token(user)}` } : {}), ...extra };
      const from = trace.length;
      return withoutRepeats(
        () => trace.slice(from).find((c) => c.url === url)?.route,
        () => fastify.inject({ method: 'GET', url, headers }),
      );
    },
    async post(url, user, body, extra) {
      const headers = { ...(user ? { authorization: `Bearer ${await token(user)}` } : {}), ...extra };
      if (body === undefined) return fastify.inject({ method: 'POST', url, headers });
      return fastify.inject({ method: 'POST', url, headers, payload: body as Record<string, unknown> });
    },
    async patch(url, user, body, extra) {
      const headers = { ...(user ? { authorization: `Bearer ${await token(user)}` } : {}), ...extra };
      return fastify.inject({ method: 'PATCH', url, headers, payload: body as Record<string, unknown> });
    },
    async put(url, user, body, extra) {
      const headers = { ...(user ? { authorization: `Bearer ${await token(user)}` } : {}), ...extra };
      return fastify.inject({ method: 'PUT', url, headers, payload: body as Record<string, unknown> });
    },
    async delete(url, user, extra) {
      const headers = { ...(user ? { authorization: `Bearer ${await token(user)}` } : {}), ...extra };
      return fastify.inject({ method: 'DELETE', url, headers });
    },
    async close() {
      await app.close();
      jwks.closeAllConnections();
      await new Promise((resolve) => jwks.close(resolve));
    },
  };
}
