// pnpm run db:seed [-- --history=<N>d]
// Гэрээ: scripts/dev/seed.sh (DATABASE_URL — 5432 шууд, migration-ий эзэн role). docs/17 «Өгөгдөл ба симулятор».
import { z } from 'zod';
import { createPool } from '../db/pool';
import { runSeed } from './seed';

export interface SeedArgs {
  historyDays: number | null;
}

export function parseSeedArgs(argv: readonly string[]): SeedArgs {
  let historyDays: number | null = null;
  for (const a of argv) {
    if (a === '--') continue; // pnpm run … -- --history=7d
    const m = /^--history=([1-9][0-9]*)d$/.exec(a);
    if (m?.[1]) {
      historyDays = Number(m[1]);
      continue;
    }
    throw new Error(`Танигдаагүй аргумент: ${a} (жишээ: --history=7d)`);
  }
  return { historyDays };
}

async function main(): Promise<void> {
  const args = parseSeedArgs(process.argv.slice(2));
  const env = z
    .object({ DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }), DB_APP_ROLE: z.string().default('gps_app') })
    .parse(process.env);

  const pool = createPool({
    connectionString: env.DATABASE_URL,
    max: 2,
    connectTimeoutMs: 10_000,
    applicationName: 'nomada-seed',
  });
  try {
    const summaries = await runSeed(pool, {
      appRole: env.DB_APP_ROLE,
      statementTimeoutMs: 60_000,
      lockTimeoutMs: 10_000,
      idleInTxTimeoutMs: 60_000,
    });
    for (const s of summaries) {
      console.log(
        `  [OK]   ${s.name} (${s.tenantId}): ${String(s.units)} машин, ${String(s.devices)} төхөөрөмж, ` +
          `${String(s.groups)} бүлэг, ${String(s.geofences)} геозон, ${String(s.users)} хэрэглэгч`,
      );
    }
  } finally {
    await pool.end();
  }

  // Хүснэгт нь хараахан үүсээгүй хэсгүүд (db/README «Хараахан хийгдээгүй»).
  console.log('  [ХИЙГДЭЭГҮЙ] Жолооч, тариф — хүснэгт нь migration-д хараахан алга');
  if (args.historyDays !== null) {
    console.log(
      `  [ХИЙГДЭЭГҮЙ] --history=${String(args.historyDays)}d: телеметрийн түүх (ClickHouse) хараахан бичигдэхгүй`,
    );
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error(`  [АЛДАА] ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}
