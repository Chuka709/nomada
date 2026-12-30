# api/ — бизнес API (NestJS + Fastify)

## Командууд
```bash
pnpm install
pnpm dev                     # .env.example-ийг .env болгоод (make dev-up шаардлагатай)
pnpm lint && pnpm typecheck
pnpm test                    # unit (Docker-гүй)
pnpm test:int                # Testcontainers: postgis + dbmate + PgBouncer (make test-int ч мөн)
pnpm mutation                # эрх, тооцооны mutation тест (docs/14), ~10 мин; дараа нь ../scripts/ci/mutation-score.py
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
- Үл хамаарах ганц зүйл: платформын админ API (`src/admin-main.ts`, ADR-0016) `src/db/platform-db.service.ts`-ээр
  зөвхөн `platform.*` SECURITY DEFINER функцийг дуудна (`gps_platform` role, хүснэгтэд шууд эрхгүй); tenant-ийн
  хүснэгтэд хандах шинэ код бүр withTenant()-аар хэвээр.
- Апп санд **NOINHERIT, superuser биш** login-оор PgBouncer-оор холбогдоно (local: `gps_api`, `db-migrate.sh pg up`
  үүсгэнэ). Login зөвхөн хоёр role-ийн гишүүн (ADR-0008): `gps_app` — `WITH INHERIT FALSE, SET TRUE` (эрх нь зөвхөн
  `SET LOCAL ROLE`-оор), `gps_session` — `WITH INHERIT TRUE, SET FALSE` (`set_config`-ийг role солихоос өмнө дуудна).
  Өөр role (`pg_monitor` гэх мэт) бүү өг. Буруу бол апп эхлэхгүй (`src/db/login-role.ts`). Seed л эзэн role-оор
  (5432) ажиллана.
- Сангийн хаалт (ADR-0008): `gps_app` нь TEMP, `set_config`, plpgsql (`DO`), session advisory lock, `lo_*`,
  `topology`/`tiger` schema-ийн эрхгүй. Шинэ санд migration-аас өмнө `db/postgres/bootstrap/session_lockdown.sql`
  (superuser) — local/CI-д `make db-migrate`, `pnpm test:int` автоматаар ажиллуулна. Шинэ extension нэмбэл
  `gps_app`-ийн EXECUTE/USAGE эрхийг хянана.
- Асуулгад `tenant_id` шүүлтүүрийг бас бич (docs/15). Хуудаслалт keyset.
- Unit-тэй холбоотой асуулга бүр хэрэглэгчийн ACL-ээр: `JOIN app.visible_unit_ids($user)` (сангийн ганц
  тодорхойлолт, db/README); эрхийг `app.has_permission`. Эрхийн каталог: `src/access/builtin-roles.ts`.
- DI-г `@Inject(TOKEN)`-оор тодорхой бич: `emitDecoratorMetadata` ашиглахгүй (tsx/Vitest SWC-гүй ажиллана).
- Шинэ endpoint бүрд tenant тусгаарлалтын integration тест (`test/int/`), `/tenant-isolation-review`.
  ID авдаг замыг `bola.int.test.ts`-д өөр tenant-ийн жинхэнэ ID-аар дуудна (404, эзэнд нь 404 биш): дутуу бол тест унана.
  GET дотор ижил SQL давтагдвал тест унана (N+1, `test/int/helpers/repeated-queries.ts`): мөр бүрд бус нэг асуулгаар унш.
  Эрх шаарддаггүй замыг `deny-by-default.int.test.ts`-ийн OPEN-д шалтгаантай нэмнэ. Админ endpoint `@RequireStaff`-гүй бол хаалттай.
- Нэвтрэлт: глобал `AuthGuard` (src/auth) — endpoint бүр анхдагчаар Bearer token шаардана; `@Public()` зөвхөн probe-д.
  Tenant-ийг зөвхөн `@CurrentPrincipal()`-аас ав (token-ийн `tenant_id` + санд идэвхтэй хэрэглэгч) — query/body/header-ээс
  хэзээ ч биш. Эрх, ACL нь сангаас (Keycloak зөвхөн хэн болохыг баталгаажуулна).
- Санг mock хийхгүй (docs/14). Migration энд биш — `db/postgres/migrations` (dbmate).
- Хамаарлын хувилбарыг яг бэхэлнэ; `pnpm-workspace.yaml`-ийн `allowBuilds`-ийг сулруулахгүй.

## Юу хийхгүй
- Pool/Client-ийг шууд ашиглах, `SET`/`RESET ROLE` бичих, tenant_id-г SQL мөрөнд залгах.
- Seed-д бодит хүн, байгууллагын өгөгдөл.
