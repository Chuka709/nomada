# ADR-0008: Апп-ын role-оос session-ий төлөвийг өөрчлөх эрхийг хураах
- Төлөв: санал (Шат 0-д батална)
- Огноо: 2026-12-13
- Нэмэлт: ADR-0005 (RLS)-ийг орлохгүй, түүний хэрэгжүүлэлтийг бэхжүүлнэ.

## Нөхцөл
ADR-0005-ын дагуу tenant тусгаарлалт нь RLS + `app.current_tenant_id()` дээр тулгуурладаг. API нь PgBouncer
transaction mode-оор холбогдож, `withTenant()` transaction бүрт `set_config('role'|'app.tenant_id', …, true)`
тавьдаг (`api/src/db/with-tenant.ts`). PR #5-ын хоёр бие даасан review (security-auditor, critical-reviewer)
дараах замыг баталгаажуулсан:

1. **Tenant context-ийг солих.** `gps_app` нь PUBLIC-ээр `set_config()`-ийг дуудаж чадна. Динамик SQL функц
   (`query_to_xml('select ' || 'set_con' || 'fig(…)')`) эсвэл `U&"…"` identifier-ээр нэг statement дотор
   tenant-ийг сольж-уншиж-буцааж болно; `set_config(…, false)` нь session-д үлдэж PgBouncer-оор дараагийн
   клиент рүү дамжина. Үүнд SQLi эсвэл хөгжүүлэгчийн алдаа хангалттай.
2. **Session-д үлдэх объект.** `gps_app` нь PUBLIC-ээр `TEMPORARY` эрхтэй. TEMP хүснэгт (жинхэнэ хүснэгтийг
   сүүдэрлэж ч чадна) ба WITH HOLD cursor COMMIT-ийн дараа backend дээр үлдэж, дараагийн tenant-д харагдана.

PR #5 эдгээрийг апп-ын түвшинд (текстэн шүүлтүүр, transaction-ий эхэнд/төгсгөлд шалгах, `RESET ALL`) хаасан.
Гэвч текстэн шүүлтүүр бол баталгаа биш: PostgreSQL-д SQL текстийг гүйцэтгэх шинэ зам (функц, extension)
гарвал дахин нээгдэнэ.

## Шийдвэр
Сангийн түвшинд, migration-оор (`db/postgres/migrations/20261213000500_session_state_lockdown.sql`):

1. `REVOKE TEMPORARY ON DATABASE <сан> FROM PUBLIC` — апп-ын role-ууд TEMP объект үүсгэж чадахгүй.
2. `REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC` — `gps_app`
   (`withTenant()`-ийн дотор ажилладаг role) тохиргоог огт өөрчилж чадахгүй.
3. Шинэ `gps_session` role (NOLOGIN, өөр эрхгүй): зөвхөн `set_config`-ийг дуудах эрхтэй. API-ийн login
   (`gps_api`) нь:
   - `gps_app`-ийн гишүүн **`WITH INHERIT FALSE, SET TRUE`** — эрх нь зөвхөн `SET LOCAL ROLE`-оор идэвхжинэ;
   - `gps_session`-ий гишүүн **`WITH INHERIT TRUE, SET FALSE`** — `withTenant()` role солихоос өмнө (login
     байхдаа) `set_config`-ийг дуудна. Нэг SELECT доторх бүх функцийн эрхийг executor эхлэхэд шалгадаг тул
     `set_config('role', 'gps_app')`-ийн дараах `set_config`-ууд login-ийн эрхээр ажиллана.
4. API эхлэхдээ (`api/src/db/login-role.ts`) шалгана: `gps_app` нь `set_config`, `TEMP` эрхгүй; login нь TEMP
   эрхгүй, зөвхөн `gps_app` + `gps_session`-ийн гишүүн. Зөрвөл апп эхлэхгүй.
5. Апп-ын түвшний хамгаалалт (PR #5) хэвээр — давхар хамгаалалт.

Production-д энэ migration-ыг **superuser** (DBA) хэрэгжүүлнэ: `pg_catalog`-ийн функцийн эрхийг зөвхөн superuser
өөрчилнө; migration эрх хүрэлцэхгүй бол алдаа өгч зогсоно (чимээгүй алгасахгүй). PostgreSQL нь Үндэсний
дата төвийн VM дээр Patroni-оор, DBA дэмжлэгтэй (`docs/04`) тул superuser хандалт бий.

## Хувилбарууд (татгалзсан шалтгаантай)
- **Зөвхөн апп-ын текстэн шүүлтүүр (PR #5 хэвээр).** Баталгаа биш — шинэ гүйцэтгэх зам гарвал нээгдэнэ.
- **Tenant бүрт тусдаа DB role (`SET ROLE tenant_<id>`).** GUC-гүй, хамгийн бат. Гэвч 20k+ unit-д олон жижиг
  tenant, role-ын удирдлага, pooler-ийн тохиргоо хүнд; ADR-0005-ын «нэг сан, tenant_id» загварыг өөрчилнө.
- **`app.tenant_id`-г SECURITY DEFINER функцээр тавьж, гарын үсэг (HMAC)-аар шалгах.** Нууц түлхүүрийг санд
  хадгалах, эргүүлэх асуудал; set_config-ийн эрхийг хураах нь энгийн бөгөөд хангалттай.
- **PgBouncer session mode + `server_reset_query = DISCARD ALL`.** Session-ий үлдэгдлийг цэвэрлэнэ, гэхдээ
  холболтын тоо 20k+ unit-ийн ачаалалд хүрэлцэхгүй (docs/15), transaction доторх context солилтыг хаахгүй.

## Үр дагавар
- Апп-ын login бүрт (production-д Vault) `gps_app`, `gps_session` гишүүнчлэлийг дээрх сонголтоор өгнө;
  local/CI-д `scripts/dev/db-migrate.sh pg up` өгдөг. Буруу бол апп эхлэхгүй (fail closed).
- `set_config`, TEMP хэрэгтэй бусад хэрэгсэл: superuser/эзэн хэвээр ажиллана (dbmate, seed, `make db-check`).
  Superuser биш role-оор logical dump (`pg_dump` нь `set_config` дууддаг) хийх бол тэр role-д `gps_session`
  өгнө. Физик нөөцлөлт (pgBackRest, `docs/06`)-д нөлөөгүй.
- TEMP хүснэгт апп-д ашиглагдахгүй — staging-д CTE эсвэл байнгын хүснэгт (`tenant_id` + RLS)-ийг ашиглана.
- Шинэ гүйцэтгэх зам (extension, функц) нэмэх бүрт `gps_app`-ийн EXECUTE эрхийг хянана.
- Migration буцаах алхамтай (эрхийг PUBLIC-д буцааж, `gps_session`-ийг устгана); CI (`db.yml`) бүгдийг
  буцааж дахин хэрэгжүүлж шалгадаг.
