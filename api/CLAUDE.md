# api/ — бизнес API (NestJS + Fastify)

## Командууд
```bash
pnpm install
pnpm dev                     # .env.example-ийг .env болгоод (make dev-up шаардлагатай)
pnpm lint && pnpm typecheck
pnpm test                    # unit (Docker-гүй)
pnpm test:int                # Testcontainers: postgis + dbmate + PgBouncer (make test-int ч мөн)
pnpm db:seed                 # make dev-seed-ээр дуудагдана (scripts/dev/seed.sh-ийн гэрээ)
```

## Дүрэм
- Санд **зөвхөн** `DatabaseService.withTenant(tenantId, fn)`-аар. `pg`-г `src/db/`, `src/seed/`-ээс өөр газар
  import хийхийг ESLint хориглоно. withTenant transaction бүрт `role=gps_app`, `app.tenant_id`, timeout-уудыг
  `set_config(…, true)`-ээр тавина — энгийн `SET` хэзээ ч бүү.
- `tx.query`-ийн текстийг PostgreSQL-ийн parser (`libpg-query`) задлана: яг **нэг** `SELECT` (INTO-гүй) / `INSERT` /
  `UPDATE` / `DELETE` (CTE, `VALUES`, `TABLE`, `ON CONFLICT` болно). `MERGE`, `EXPLAIN`, DDL, `SET`, `DO`, cursor,
  `SELECT … INTO` татгалзагдана. Модны аль ч хэсэгт `set_config`, `…_to_xml…`, `ts_stat`, `ts_rewrite`, session
  advisory lock (`*_xact_*` болно), `lo_*`, `dblink*` функц байвал татгалзана. COMMIT-ийн өмнө role/tenant
  өөрчлөгдсөн, TEMP хүснэгт эсвэл holdable cursor үүссэн бол ROLLBACK. TEMP хүснэгт хэрэглэхгүй (staging-д CTE).
  fn дотор гадны I/O хийхгүй (`idle_in_transaction_session_timeout`).
- SQL текстийг string залгаж үүсгэхгүй (template `${}`, `+`, `join`) — утгыг зөвхөн `$1, $2`-оор (ESLint).
  SQLi нь нэг statement дотор tenant context-ийг сольж болзошгүй.
- Апп санд **NOINHERIT, superuser биш, зөвхөн gps_app-ийн гишүүн** (`WITH INHERIT FALSE, SET TRUE`) login-оор (local: `gps_api`, `db-migrate.sh pg up`
  үүсгэнэ) PgBouncer-оор холбогдоно. Эзэн/superuser-ээр холбогдвол апп эхлэхгүй (`src/db/login-role.ts`).
  Seed л эзэн role-оор (5432) ажиллана.
- Асуулгад `tenant_id` шүүлтүүрийг бас бич (docs/15). Хуудаслалт keyset.
- DI-г `@Inject(TOKEN)`-оор тодорхой бич: `emitDecoratorMetadata` ашиглахгүй (tsx/Vitest SWC-гүй ажиллана).
- Шинэ endpoint бүрд tenant тусгаарлалтын integration тест (`test/int/`), `/tenant-isolation-review`.
- Санг mock хийхгүй (docs/14). Migration энд биш — `db/postgres/migrations` (dbmate).
- Хамаарлын хувилбарыг яг бэхэлнэ; `pnpm-workspace.yaml`-ийн `allowBuilds`-ийг сулруулахгүй.

## Юу хийхгүй
- Pool/Client-ийг шууд ашиглах, `SET`/`RESET ROLE` бичих, tenant_id-г SQL мөрөнд залгах.
- Seed-д бодит хүн, байгууллагын өгөгдөл.
