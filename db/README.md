# db/ — сангийн migration

| Сан | Хавтас | Хэрэгсэл |
|---|---|---|
| PostgreSQL 17 + PostGIS | `postgres/migrations/` | dbmate (docker image), цэвэр SQL |
| ClickHouse | `clickhouse/migrations/` | dbmate |

Файл бүр `-- migrate:up` ба `-- migrate:down` хэсэгтэй — буцаах алхамгүй migration-ыг хүлээж авахгүй.
ORM migration ашиглахгүй: RLS (`FORCE`, `USING` + `WITH CHECK`, `(select fn())`) гараар бичсэн SQL шаарддаг.
API-ийн төрлийг (Drizzle гэх мэт) сангаас уншиж үүсгэнэ.

## Командууд

```bash
make db-migrate                    # бүх шинэ migration (pg + ch)
make db-status
make db-rollback DB=pg             # сүүлийн нэгийг буцаах
make db-new DB=pg NAME=add_drivers # загвар үүсгэх
make db-check                      # RLS бүтэц + tenant тусгаарлалтын тест
```

CI (`.github/workflows/db.yml`) migration → `db-check` → бүгдийг буцаах → дахин хэрэгжүүлэх → `db-check`.

## PostgreSQL-ийн дүрэм

- **Машины архив:** `units.status = 'deleted'` + `archived_at` нь архив (сэргээж болно), `archived_at`-гүй нь эцсийн устгал.
  Машин уншдаг асуулга бүр `status <> 'deleted'` шүүнэ: архив, устгал хоёулаа хасагдана.
- **Төлбөрийн сар (ADR-0024):** `billing_unit_months` (байгууллага, сар, машин)-ийг машины trigger ба `app.open_billing_month()`
  (тайлангийн процесс 10 минут тутам, байгууллагын цагаар) бичнэ. Апп зөвхөн уншина. Мөрийг гараар бүү зас.
- **Модуль ба үнэ (ADR-0024):** `tenant_modules` (юу асаалттай, `ends_on` хүртэл), `billing_module_months` (аль сард бодогдох),
  `app.price_list` ба `tenant_prices` (сарын 1-нээс хүчинтэй хувилбар; өнгөрсөн, одоогийн сар өөрчлөгдөхгүй). Үнийг зөвхөн
  `app.price_on()`-оор уншина. Апп зөвхөн `module_requests`-д хүсэлт нэмнэ; асаах, цуцлах, үнэ тогтоох нь `platform.*` функц.
- **Нэхэмжлэл (ADR-0024):** `invoices`, мөр, төлбөрийг зөвхөн `platform.*`, `app.*` функц бичнэ; апп зөвхөн уншина.
  `invoice_charges` (сар, зүйл, машин) нь юуг аль хэдийн нэхэмжилснийг хадгалж, давхар нэхэмжлэхээс хамгаална. Гарсан
  нэхэмжлэлийг trigger хөлдөөнө.
- **Үйлдлийн бүртгэл:** `audit_log`-ийг trigger бичнэ (`app.tg_audit_row`, `app.tg_audit_link`). Тохиргооны шинэ хүснэгтэд
  trigger-ийг migration-д нь хамт нэмнэ; хувийн, нууц баганыг «утгагүй» жагсаалтад. Бүртгэх шаардлагагүй бол
  `tests/audit_log.sql`-ийн жагсаалтад шалтгаантай нь бичнэ — эс бөгөөс `make db-check` унана.
- **Role:** `gps_app` (апп) нь хүснэгтийн эзэн биш, `BYPASSRLS` биш. `gps_relay` нь зөвхөн
  `outbox`-ийг tenant-аас үл хамааран уншина (тусдаа policy). Хоёулаа `NOLOGIN` — LOGIN, нууц үгийг
  орчин бүр тусад нь (Vault) өгнө.
- **Session-ий төлөв (ADR-0008):** `TEMPORARY`, `set_config()`, plpgsql USAGE (`DO`), session advisory lock,
  large object функц, `topology`/`tiger` schema-ийн эрх PUBLIC-ээс хураагдсан. `set_config`-ийг зөвхөн `gps_session` (NOLOGIN) дуудна. Эрхийг
  `postgres/bootstrap/session_lockdown.sql` (superuser, migration-аас өмнө) өгнө; migration `…000500` зөвхөн шалгана.
  API-ийн login: `GRANT gps_app … WITH INHERIT FALSE, SET TRUE`, `GRANT gps_session … WITH INHERIT TRUE, SET FALSE`
  (local: `scripts/dev/db-migrate.sh`). Тест/скриптэд tenant-ийг `SET LOCAL ROLE gps_app`-аас **өмнө** тавина.
  `SET`/`RESET` командыг эрх хаадаггүй — тэдгээрийг `withTenant()`-ийн parser хаана.
- **Tenant context:** апп transaction бүрт `set_config('app.tenant_id', $1, true)` (= `SET LOCAL`).
  Тавиагүй бол `app.current_tenant_id()` = NULL → ямар ч мөр харагдахгүй.
- **tenant_id-тэй хүснэгт бүр:** `ENABLE` + `FORCE ROW LEVEL SECURITY`; `gps_app`-д
  `USING` + `WITH CHECK` нь `(SELECT app.current_tenant_id())`; `tenant_id`-аар эхэлсэн индекс;
  `UNIQUE (tenant_id, id)`.
- **Хүснэгт хоорондын FK** нь `(tenant_id, …)` нийлмэл — өөр tenant-ийн мөрийг заах боломжгүй.
- `checks/rls.sql` дээрхийг `information_schema`/`pg_catalog`-аас шалгана; `tests/*.sql` нь
  `gps_app`/`gps_relay` role-оор жинхэнэ RLS-ийн эсрэг ажиллаж ROLLBACK хийнэ.
- Expand → migrate → contract (docs/14). Том хүснэгтэд `CREATE INDEX CONCURRENTLY` + `lock_timeout`
  (dbmate-д тухайн файлыг `-- migrate:up transaction:false` болгоно).

### Хуучин хувилбартай нийцэх (ADR-0040)

Deploy хийхэд migration эхэлж орж, хуучин код шинэ сантай хэсэг хугацаанд ажиллана. PR бүрд CI хоёр зүйл шалгана:

- `cd api && pnpm migration-compat` — шинэ migration-д устгах, нэр солих, заавал бөглүүлэх, бичилт түгжих үйлдэл бий эсэх.
- `./scripts/ci/old-code-new-db.sh api|stream` — base-ийн кодын integration тестийг энэ branch-ийн сан дээр ажиллуулна.

| Хийх зүйл | Эхний PR | Гарсны дараах PR |
|---|---|---|
| Багана устгах | код уншихаа, бичихээ болино (NOT NULL-ыг авна) | багана устгана |
| Нэр, төрөл солих | шинэ багана нэмж хоёуланд нь бичнэ, хуучныг нөхнө | шинээс уншиж, дараа нь хуучныг устгана |
| Заавал бөглөх болгох | код бөглөдөг болно, хуучныг нөхнө | `SET NOT NULL` |
| Функцийн параметр солих | шинэ функц нэмнэ | хуучныг устгана |
| Том хүснэгтэд индекс | тусдаа файл: `transaction:false`, нэг `CREATE INDEX CONCURRENTLY` | |

Аюулгүй гэдэг нь тодорхой бол (хуучин код ашиглахаа больсон, хүснэгт жижиг) шинэ migration-ийн `migrate:up` дотор шалтгааныг бичнэ:
`-- compat: drop-column 1.4 хувилбараас хойш ашиглаагүй`. Ажилласан migration-ийг засахгүй.

## ClickHouse-ийн дүрэм

- ADR 0001: `ORDER BY (tenant_id, unit_id, device_time)`, сараар partition, TTL.
- Codec, багц insert: docs/15 «ClickHouse». Шинэ багана `DEFAULT`-тай.
- Нэг файлд нэг statement (ClickHouse-ийн драйвер олон statement дэмжихгүй).
- Production: `Replicated*MergeTree` + `ON CLUSTER` — кластерын топологи шийдэгдэхэд ADR-аар.
  Local нэг node.

## Хэрэглэгч, үүрэг, ACL (docs/07)

- `roles` + `role_permissions` (эрх нь `app.permission` domain — каталог `api/src/access/builtin-roles.ts`-тэй ижил,
  integration тест шалгана; шинэ эрх = шинэ migration). Анхны 6 үүргийг tenant бүрт хуулна.
- `users`: `idp_subject` = Keycloak-ийн `sub`, `(tenant_id, idp_subject)` давтагдашгүй (нэг хүн хэд хэдэн tenant-д
  тусдаа мөртэй). `unit_access`: `all` эсвэл `groups` (`user_unit_groups` + дэд бүлгүүд).
- **Харах unit-ийн ганц тодорхойлолт:** `app.visible_unit_ids(user_id)`; эрх: `app.has_permission(user_id, perm)`.
  SECURITY INVOKER — RLS үйлчилнэ; идэвхгүй хэрэглэгч, өөр tenant-ийн ID → хоосон. API, Centrifugo-гийн токен,
  тайлан бүгд эднийг ашиглана — ACL-ийг өөр газар дахин бичихгүй.

## Хараахан хийгдээгүй (дараагийн migration)

- `tenants.unit_limit`-ийг сангийн түвшинд шалгах (зэрэгцээ үүсгэлтэд, docs/07).
- `devices` өөрчлөгдөхөд `device.registry` outbox мессеж (апп эсвэл trigger).
- Аялал, үйл явдал, өдрийн нэгтгэл (ClickHouse, stream processor-той хамт).
- ClickHouse row policy (ADR 0005) — API давхаргын шүүлтүүрийн нэмэлт хамгаалалт.
