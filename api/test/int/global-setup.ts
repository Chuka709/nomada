// Integration тестийн орчин (docs/17 «Тест ба local орчин»): compose-ийг ашиглахгүй, өөрийн контейнер.
//   postgis      — compose-той ижил image (digest)
//   dbmate       — scripts/dev/db-migrate.sh-тэй ижил image → db/postgres/migrations
//   clickhouse   — compose-той ижил image; db/clickhouse/migrations-ийн `migrate:up` хэсэг (HTTP)
//   pgbouncer    — transaction mode, DEFAULT_POOL_SIZE=1: бүх transaction НЭГ backend холболтыг
//                  хуваалцана → tenant context дамжвал тест шууд илрүүлнэ.
// Апп `gps_api` (LOGIN, gps_app-ийн гишүүн, superuser биш) хэрэглэгчээр холбогдоно — production-той адил.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { GenericContainer, Network, Wait, type StartedNetwork, type StartedTestContainer } from 'testcontainers';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    /** 5432 шууд, migration-ий эзэн (superuser `gps`) — seed.sh-тэй адил. */
    ownerUrl: string;
    /** PgBouncer (transaction mode), `gps_api`. */
    appUrl: string;
    /** 5432 шууд, `gps_notify`-ийн гишүүн login (анхааруулга хүргэгч). */
    notifyUrl: string;
    /** 5432 шууд, `gps_reports`-ийн гишүүн login (тайлан гаргагч). */
    reportsUrl: string;
    /** 5432 шууд, `gps_purge`-ийн гишүүн login (гэрээ дууссаныг устгагч). */
    purgeUrl: string;
    /** `dispatch` процессын login. */
    dispatchUrl: string;
    /** Valkey (сүүлийн төлөв). */
    valkeyUrl: string;
    /** ClickHouse HTTP (8123), `gps` DB, хэрэглэгч `gps` / CH_PW — Valkey-гүй үеийн сүүлийн төлөв. */
    clickhouseUrl: string;
    /** Объект сан (S3 API, SeaweedFS). */
    s3Url: string;
  }
}

const REPO = resolve(__dirname, '../../..');

function imageFrom(file: string, re: RegExp): string {
  const m = re.exec(readFileSync(resolve(REPO, file), 'utf8'));
  if (!m?.[1]) throw new Error(`Image олдсонгүй: ${file} ${String(re)}`);
  return m[1];
}

const PG_IMAGE = imageFrom('infra/local/compose.yaml', /image:\s*(postgis\/postgis:\S+)/);
const PGBOUNCER_IMAGE = imageFrom('infra/local/compose.yaml', /image:\s*(edoburu\/pgbouncer:\S+)/);
const VALKEY_IMAGE = imageFrom('infra/local/compose.yaml', /image:\s*(valkey\/valkey:\S+)/);
const limited = (name: string, quota: string): string => `<${name}><password>${name}</password><networks><ip>::/0</ip></networks>
  <profile>${name}</profile><quota>${quota}</quota><grants><query>GRANT SELECT ON gps.positions</query></grants></${name}>`;
const TEST_LIMITS = `<clickhouse>
  <profiles><test_quota/><test_size><max_rows_to_read>1</max_rows_to_read></test_size></profiles>
  <quotas><test_quota><keyed/><interval><duration>86400</duration><queries>2</queries></interval></test_quota></quotas>
  <users>${limited('test_quota', 'test_quota')}${limited('test_size', 'default')}</users>
</clickhouse>`;
const CLICKHOUSE_IMAGE = imageFrom('infra/local/compose.yaml', /image:\s*(clickhouse\/clickhouse-server:\S+)/);
const S3_IMAGE = imageFrom('infra/local/compose.yaml', /image:\s*(chrislusf\/seaweedfs:\S+)/);
export const CH_PW = 'gps_ch_test';
const DBMATE_IMAGE = imageFrom('scripts/dev/db-migrate.sh', /DBMATE_IMAGE:-([^}]+)\}/);

const OWNER_PW = 'gps_test';
const APP_PW = 'gps_api_test';
const NOTIFY_PW = 'gps_notify_test';
const REPORTS_PW = 'gps_reports_test';
const PURGE_PW = 'gps_purge_test';
const DISPATCH_PW = 'gps_dispatch_test';

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const started: StartedTestContainer[] = [];
  let network: StartedNetwork | undefined;
  const teardown = async (): Promise<void> => {
    for (const c of started.reverse()) await c.stop();
    await network?.stop();
  };

  try {
    network = await new Network().start();

    const valkey = await new GenericContainer(VALKEY_IMAGE)
      .withExposedPorts(6379)
      .withWaitStrategy(Wait.forLogMessage(/Ready to accept connections/))
      .start();
    started.push(valkey);
    project.provide('valkeyUrl', `redis://${valkey.getHost()}:${String(valkey.getMappedPort(6379))}`);

    const ch = await new GenericContainer(CLICKHOUSE_IMAGE)
      .withEnvironment({ CLICKHOUSE_USER: 'gps', CLICKHOUSE_PASSWORD: CH_PW, CLICKHOUSE_DB: 'gps' })
      // Админ API-ийн хэрэглэгч (ADR-0016): local-тай ижил файл — зөвхөн undecoded_packets.
      .withCopyFilesToContainer([
        {
          source: resolve(REPO, 'infra/local/clickhouse/users.d/gps-admin.xml'),
          target: '/etc/clickhouse-server/users.d/gps-admin.xml',
        },
        {
          source: resolve(REPO, 'infra/local/clickhouse/users.d/gps-api.xml'),
          target: '/etc/clickhouse-server/users.d/gps-api.xml',
        },
        {
          source: resolve(REPO, 'infra/local/clickhouse/users.d/gps-reports.xml'),
          target: '/etc/clickhouse-server/users.d/gps-reports.xml',
        },
        {
          source: resolve(REPO, 'infra/local/clickhouse/users.d/gps-purge.xml'),
          target: '/etc/clickhouse-server/users.d/gps-purge.xml',
        },
      ])
      // Хязгаарт хүрэх үеийг шалгах хэрэглэгчид (clickhouse-limits.int.test.ts).
      .withCopyContentToContainer([{ content: TEST_LIMITS, target: '/etc/clickhouse-server/users.d/test-limits.xml' }])
      .withExposedPorts(8123)
      .withWaitStrategy(Wait.forHttp('/ping', 8123))
      .withStartupTimeout(180_000)
      .start();
    started.push(ch);
    const chUrl = `http://${ch.getHost()}:${String(ch.getMappedPort(8123))}`;
    const chDir = resolve(REPO, 'db/clickhouse/migrations');
    for (const f of readdirSync(chDir).filter((x) => x.endsWith('.sql')).sort()) {
      const up = readFileSync(resolve(chDir, f), 'utf8').split('-- migrate:up')[1]?.split('-- migrate:down')[0];
      if (!up?.trim()) throw new Error(`ClickHouse migration-д migrate:up алга: ${f}`);
      const res = await fetch(`${chUrl}/?database=gps`, {
        method: 'POST',
        body: up,
        headers: { 'X-ClickHouse-User': 'gps', 'X-ClickHouse-Key': CH_PW },
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`ClickHouse migration ${f}: ${await res.text()}`);
    }
    project.provide('clickhouseUrl', chUrl);

    const s3 = await new GenericContainer(S3_IMAGE)
      .withCommand(['server', '-s3', '-dir=/data', '-ip.bind=0.0.0.0'])
      .withExposedPorts(8333)
      .withWaitStrategy(Wait.forHttp('/', 8333).forStatusCodeMatching((c) => c < 500))
      .withStartupTimeout(180_000)
      .start();
    started.push(s3);
    project.provide('s3Url', `http://${s3.getHost()}:${String(s3.getMappedPort(8333))}`);

    const pg = await new GenericContainer(PG_IMAGE)
      .withNetwork(network)
      .withNetworkAliases('postgres')
      .withEnvironment({ POSTGRES_USER: 'gps', POSTGRES_PASSWORD: OWNER_PW, POSTGRES_DB: 'gps' })
      .withExposedPorts(5432)
      .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
      .withStartupTimeout(300_000) // HDD, ачаалалтай WSL: 2 мин хүрэлцэхгүй байсан (onboarding хэмжилт)
      .start();
    started.push(pg);
    const ownerUrl = `postgresql://gps:${OWNER_PW}@${pg.getHost()}:${String(pg.getMappedPort(5432))}/gps`;

    // ADR-0008: session-ий хаалт migration-аас өмнө (superuser; scripts/dev/db-migrate.sh-тэй адил).
    const boot = new Client({ connectionString: ownerUrl });
    await boot.connect();
    try {
      await boot.query(readFileSync(resolve(REPO, 'db/postgres/bootstrap/session_lockdown.sql'), 'utf8'));
    } finally {
      await boot.end();
    }

    const migrationsDir = resolve(REPO, 'db/postgres/migrations');
    const migrate = await new GenericContainer(DBMATE_IMAGE)
      .withNetwork(network)
      .withBindMounts([{ source: migrationsDir, target: '/db/migrations', mode: 'ro' }])
      .withCommand([
        '--url', `postgres://gps:${OWNER_PW}@postgres:5432/gps?sslmode=disable`,
        '--migrations-dir', '/db/migrations', '--no-dump-schema', '--wait', '--wait-timeout', '60s', 'up',
      ])
      .withWaitStrategy(Wait.forOneShotStartup())
      .withStartupTimeout(300_000)
      .start();
    started.push(migrate);

    const owner = new Client({ connectionString: ownerUrl });
    await owner.connect();
    try {
      // dbmate-ийн гарах кодоос үл хамааран: бүх migration хэрэгжсэн эсэхийг баталгаажуулна.
      const expected = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).length;
      const { rows } = await owner.query<{ n: number }>('SELECT count(*)::int AS n FROM schema_migrations');
      if (rows[0]?.n !== expected) {
        throw new Error(`Migration дутуу: ${String(rows[0]?.n)}/${String(expected)}`);
      }
      // LOGIN-ийг орчин бүр өгнө (20261213000100_base.sql); энд тестийн апп хэрэглэгч — scripts/dev/db-migrate.sh-ийн
      // local role-той адил (ADR-0008): gps_app-ийн эрх зөвхөн withTenant()-ийн SET LOCAL ROLE-оор идэвхжинэ,
      // RESET ROLE хийвэл эрхгүй; set_config-ийг gps_session-ээр (өвлөж) дуудна.
      await owner.query(
        `CREATE ROLE gps_api LOGIN PASSWORD '${APP_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOINHERIT`,
      );
      await owner.query('GRANT gps_app TO gps_api WITH INHERIT FALSE, SET TRUE');
      await owner.query('GRANT gps_session TO gps_api WITH INHERIT TRUE, SET FALSE');
      await owner.query(
        `CREATE ROLE gps_notifier LOGIN PASSWORD '${NOTIFY_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
      );
      await owner.query('GRANT gps_notify TO gps_notifier WITH INHERIT TRUE, SET FALSE');
      await owner.query(
        `CREATE ROLE gps_reporter LOGIN PASSWORD '${REPORTS_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
      );
      await owner.query('GRANT gps_reports TO gps_reporter WITH INHERIT TRUE, SET FALSE');
      await owner.query(
        `CREATE ROLE gps_purger LOGIN PASSWORD '${PURGE_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
      );
      await owner.query('GRANT gps_purge TO gps_purger WITH INHERIT TRUE, SET FALSE');
      await owner.query(
        `CREATE ROLE gps_dispatcher LOGIN PASSWORD '${DISPATCH_PW}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`,
      );
      await owner.query('GRANT gps_dispatch TO gps_dispatcher WITH INHERIT TRUE, SET FALSE');
    } finally {
      await owner.end();
    }

    const bouncer = await new GenericContainer(PGBOUNCER_IMAGE)
      .withNetwork(network)
      .withEnvironment({
        DB_HOST: 'postgres',
        DB_USER: 'gps_api',
        DB_PASSWORD: APP_PW,
        DB_NAME: 'gps',
        POOL_MODE: 'transaction',
        MAX_PREPARED_STATEMENTS: '200',
        AUTH_TYPE: 'scram-sha-256',
        DEFAULT_POOL_SIZE: '1',
      })
      .withExposedPorts(5432)
      .withWaitStrategy(Wait.forListeningPorts())
      .start();
    started.push(bouncer);

    project.provide('ownerUrl', ownerUrl);
    project.provide('reportsUrl', ownerUrl.replace(`gps:${OWNER_PW}@`, `gps_reporter:${REPORTS_PW}@`));
    project.provide('purgeUrl', ownerUrl.replace(`gps:${OWNER_PW}@`, `gps_purger:${PURGE_PW}@`));
    project.provide('dispatchUrl', ownerUrl.replace(`gps:${OWNER_PW}@`, `gps_dispatcher:${DISPATCH_PW}@`));
    project.provide('notifyUrl', ownerUrl.replace(`gps:${OWNER_PW}@`, `gps_notifier:${NOTIFY_PW}@`));
    project.provide(
      'appUrl',
      `postgresql://gps_api:${APP_PW}@${bouncer.getHost()}:${String(bouncer.getMappedPort(5432))}/gps`,
    );
  } catch (err) {
    await teardown();
    throw err;
  }
  return teardown;
}
