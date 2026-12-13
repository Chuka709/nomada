# ADR-0008: Апп-ын role-оос session-ий төлөвийг өөрчлөх эрхийг хураах
- Төлөв: санал (Шат 0-д батална)
- Огноо: 2026-12-13
- Нэмэлт: ADR-0005 (RLS)-ийг орлохгүй, түүний хэрэгжүүлэлтийг бэхжүүлнэ.

## Нөхцөл
ADR-0005-ын дагуу tenant тусгаарлалт нь RLS + `app.current_tenant_id()` дээр тулгуурладаг. API нь PgBouncer
transaction mode-оор холбогдож, `withTenant()` transaction бүрт `set_config('role'|'app.tenant_id', …, true)`
тавьдаг (`api/src/db/with-tenant.ts`). PR #5, #8-ийн review (security-auditor, critical-reviewer) дараах замыг
баталгаажуулсан:

1. **Tenant context-ийг солих.** `gps_app` нь PUBLIC-ээр `set_config()`-ийг дуудаж чадна. Динамик SQL функц
   (`query_to_xml('select ' || 'set_con' || 'fig(…)')`), `U&"…"` identifier, `UPDATE pg_settings`-ээр нэг
   statement дотор tenant-ийг сольж-уншиж-буцааж болно. Үүнд SQLi эсвэл хөгжүүлэгчийн алдаа хангалттай.
2. **Session-д үлдэх объект.** `gps_app` нь PUBLIC-ээр `TEMPORARY` эрхтэй. TEMP хүснэгт (жинхэнэ хүснэгтийг
   сүүдэрлэж ч чадна), WITH HOLD cursor, session advisory lock COMMIT-ийн дараа backend дээр үлдэж дараагийн
   tenant-д нөлөөлнө. Large object-д RLS байхгүй — бүх tenant нэг `gps_app` тул хооронд нь харагдана.

## Шийдвэр
Хоёр давхаргаар хаана.

**A. Сангийн түвшин** — `db/postgres/bootstrap/session_lockdown.sql` (superuser, idempotent, сан бүрт):
1. `REVOKE TEMPORARY ON DATABASE <сан> FROM PUBLIC`.
2. `REVOKE EXECUTE ON FUNCTION pg_catalog.set_config(text, text, boolean) FROM PUBLIC`; зөвхөн шинэ
   `gps_session` (NOLOGIN, өөр эрх, гишүүнчлэлгүй) дуудна. `UPDATE pg_settings` мөн 42501 болно.
3. Session advisory lock (`pg_advisory_*`, `pg_try_advisory_*` — нэрийн хэв маягаар, ирээдүйн функцийг ч),
   large object (`lo_*`, `loread`, `lowrite`) функцийн EXECUTE-ийг PUBLIC-ээс хураана. `*_xact_*` lock хэвээр.
4. `REVOKE USAGE ON LANGUAGE plpgsql FROM PUBLIC` — `DO` блок (доторх `EXECUTE` нь `SET` хүртэл ажиллуулдаг)
   хаагдана. Байгаа plpgsql функц, trigger-ийг дуудахад USAGE хэрэггүй. Санг эзэмшигч (`datdba`, migration) USAGE
   авна.
5. postgis image суулгадаг `topology`, `tiger`, `tiger_data` schema-ийн эрхийг PUBLIC-ээс хураана (PUBLIC-д
   нээлттэй 100+ функц, динамик SQL-тэй).

API-ийн login (`gps_api`): `gps_app`-ийн гишүүн **`WITH INHERIT FALSE, SET TRUE`** (эрх нь зөвхөн
`SET LOCAL ROLE`-оор), `gps_session`-ий гишүүн **`WITH INHERIT TRUE, SET FALSE`** (`withTenant()` role солихоос
өмнө, login байхдаа `set_config`-ийг дуудна; нэг SELECT доторх функцийн эрхийг executor эхлэхэд шалгадаг тул
дараагийн `set_config`-ууд ч login-ий эрхээр ажилладаг — PG 17-д баталсан).

Migration `20261213000500_session_state_lockdown.sql` эрхийг **өөрчлөхгүй, зөвхөн шалгана**: хаалт хийгдээгүй бол
алдаа өгч, дараагийн migration-ыг зогсооно. Тиймээс migration-ыг эзэн (superuser биш) role-оор ажиллуулна —
хүснэгтийн эзэмшил superuser руу шилжихгүй. API эхлэхдээ (`api/src/db/login-role.ts`) мөн шалгана: `gps_app` нь
`set_config`/TEMP/plpgsql эрхгүй, `pg_catalog`/`information_schema`/`public`/`app`-аас өөр schema-д хандахгүй;
login TEMP эрхгүй, `set_config`-ийг дуудаж чадна, `gps_session` руу SET ROLE хийж чадахгүй, зөвхөн `gps_app` +
`gps_session`-ий гишүүн; `gps_session` NOLOGIN, гишүүнчлэлгүй, объект эзэмшдэггүй, хүснэгтийн grant-гүй. Зөрвөл апп
эхлэхгүй.

**B. Апп-ын түвшин** — `withTenant()`: statement-ийг PostgreSQL 17-ийн parser-аар (`libpg-query`, WASM) задалж
яг нэг `SELECT` (INTO-гүй) / `INSERT` / `UPDATE` / `DELETE` байхыг, модонд хориотой функц (`set_config`,
`…_to_xml…`, `ts_stat`, `ts_rewrite`, session advisory lock, `lo_*`, `dblink*`) байхгүйг шаардана; эхэнд ба
COMMIT-ийн өмнө context, TEMP, holdable cursor-ийг шалгана. Regex шүүлтүүр гурван удаа тойрогдсон (эхэнд `;`,
nested comment, `--` comment-ийг `\r` дуусгах + `E'\x3b'`) тул parser-ыг сонгов. Хууль ёсны асуулгаас `MERGE`,
`EXPLAIN`, `SELECT … INTO` татгалзагдана; comment, string доторх `;`, `/*` зөвшөөрөгдөнө.

### Хязгаар (заавал унших)
Функцийн эрх `SET`/`RESET`/`SET ROLE` **командыг хаадаггүй**: `gps_app` нь `SET LOCAL app.tenant_id = …`
ажиллуулж чадна; `RESET ROLE` хийвэл login (`gps_session`-ий эрхтэй) болно. Эдгээрийг B (parser) хаана; `DO`-г A.4
нэмж хаана. Сангийн давхарга нь SELECT/DML дотор гүйцэтгэгдэх замуудыг (динамик SQL, `pg_settings`, TEMP, lock,
large object, extension-ий schema) хаана.
Бүрэн сангийн баталгаа хэрэгтэй бол дараагийн алхам: `app.tenant_id`-г PGC_SUSET болгох жижиг extension
(`GRANT SET ON PARAMETER`) + SECURITY DEFINER «нэг удаа тавих» функц — тэгвэл login-д `gps_session` хэрэггүй.

## Хувилбарууд (татгалзсан шалтгаантай)
- **Зөвхөн апп-ын шүүлтүүр.** Баталгаа биш — regex шүүлтүүр гурван удаа тойрогдсон (PR #8 review-ууд).
- **Regex allowlist.** PostgreSQL-ийн лексер (nested comment, `\r`, `E''` escape, `U&`)-тэй зөрдөг; parser нь
  серверийн grammar-тай ижил.
- **Эрхийг migration дотор өгөх.** Production-д migration superuser шаардаж, эсвэл бүх migration superuser-ээр
  ажиллаж хүснэгтийн эзэмшил зөрнө; non-superuser зам CI-д шалгагдахгүй. Bootstrap + шалгах migration-ыг сонгов.
- **Tenant бүрт тусдаа DB role (`SET ROLE tenant_<id>`).** GUC-гүй, хамгийн бат. Гэвч 20k+ unit-д олон жижиг
  tenant, role-ын удирдлага, pooler-ийн тохиргоо хүнд; ADR-0005-ын «нэг сан, tenant_id» загварыг өөрчилнө.
- **`app.tenant_id`-г HMAC-аар шалгах.** Нууц түлхүүрийг санд хадгалах, эргүүлэх асуудал.
- **PgBouncer session mode + `DISCARD ALL`.** Холболтын тоо 20k+ unit-ийн ачаалалд хүрэлцэхгүй (docs/15),
  transaction доторх context солилтыг хаахгүй.

## Үр дагавар
- **DBA runbook:** шинэ сан бүрт (мөн PostgreSQL major upgrade, `pg_dump`-аас сэргээсний дараа) migration-аас өмнө
  `psql -X -v ON_ERROR_STOP=1 -d <сан> -f db/postgres/bootstrap/session_lockdown.sql`-ийг superuser-ээр.
  Local/CI-д `scripts/dev/db-migrate.sh pg up`, `api/test/int/global-setup.ts` автоматаар ажиллуулна.
- Апп-ын login бүрт (production-д Vault) `gps_app`, `gps_session` гишүүнчлэлийг дээрх сонголтоор өгнө. Буруу бол
  апп эхлэхгүй (fail closed). **Login-д өөр role (`pg_monitor`, `pg_read_all_stats`, Vault-ийн group role гэх мэт)
  бүү өг** — boot зогсоно; мониторинг тусдаа login-оор.
- Migration-ыг superuser биш эзэнээр ажиллуулбал тэр нь санг эзэмшигч (`datdba`) байх ёстой — bootstrap зөвхөн түүнд
  plpgsql USAGE өгнө.
- **Logical dump:** `pg_dump` функцийн ACL-ийг хадгалдаг, харин сангийн TEMP эрхийг зөвхөн `--create`-тэй үед
  бичдэг; сэргээхэд `gps_session` урьдчилан байх ёстой. Сэргээсний дараа bootstrap-ийг дахин ажиллуулна (мартвал
  boot-ийн шалгалт барина). Физик нөөцлөлт (pgBackRest, `docs/06`)-д нөлөөгүй.
- `set_config`, TEMP, large object хэрэгтэй хэрэгсэл superuser/эзэн хэвээр (dbmate, seed, `make db-check`).
  Superuser биш role-оор logical dump хийх бол тэр role-д `gps_session` өгнө.
- TEMP хүснэгт апп-д ашиглагдахгүй — staging-д CTE эсвэл байнгын хүснэгт (`tenant_id` + RLS).
- Migration-ий `down` юу ч хийхгүй: эрхийг буцаах нь (урьдын ACL-ийг мэдэхгүй тул) DBA-ийн гарын ажил —
  тухайн cluster-ийн өмнөх төлөвөөр (`GRANT TEMPORARY ON DATABASE <сан> TO PUBLIC` гэх мэт).
- **Хянасан, хаагаагүй:** PostGIS core-ийн PUBLIC plpgsql функцүүд (`st_findextent`, `addgeometrycolumn`, …) динамик
  SQL ажиллуулдаг. `st_findextent(text, text)`-ээр injection хийж болдгийг critical-reviewer баталсан ч нөлөө нь
  хязгаарлагдмал: FOR-EXECUTE нь нэг SELECT, `SET` хориотой, `set_config`/TEMP/`DO` хаалттай. `pg_notify` нээлттэй
  (LISTEN хийх хэрэглэгч байхгүй). Шинэ extension, функц нэмэх бүрт `gps_app`-ийн EXECUTE эрхийг хянана.
