# ADR-0016: Платформын ажилтны хандалт — тусдаа realm, тусдаа API, зөвхөн SECURITY DEFINER функцээр, бүгдийг аудитлана
- Төлөв: санал
- Огноо: 2026-12-16
- Нэмэлт: ADR-0005 (RLS), ADR-0008 (session lockdown)-ийг сулруулахгүй. docs/07 «Админ панелийн хуудаснууд»,
  docs/05 (MFA, audit, «хэрэглэгчээр нэвтрэх»), docs/03 §4 (танигдаагүй төхөөрөмж), M08, M09.

## Нөхцөл
docs/07-д платформын (танай компанийн) дотоод үүргүүд байна: супер админ, дэмжлэг, санхүү, суурилуулагч. Тэдний
хуудаснуудын зарим нь **ямар ч tenant-д харьяалагдахгүй** эсвэл **олон tenant-ийг хамардаг**:
- Танигдаагүй төхөөрөмж (docs/03 §4): холбогдсон боловч бүртгэлгүй IMEI → tenant-д оноох. Мэдээлэл нь ClickHouse
  `undecoded_packets` (`reason = UNKNOWN_DEVICE`, tenant_id хоосон).
- Decode болоогүй пакет (DLQ) жагсаалт, дахин боловсруулах (M08, docs/12).
- Tenant үүсгэх/блоклох, тариф, unit-ийг tenant хооронд шилжүүлэх, «хэрэглэгчээр нэвтрэх».

Одоогийн бүх хандалт tenant-д уягдсан: token-д `tenant_id` заавал (`token-verifier.ts`), `withTenant()` нь
`app.tenant_id`-г тавьж RLS-ээр шүүнэ, `gps_app` нь BYPASSRLS-гүй (ADR-0005, 0008). Энэ хамгаалалтыг сулруулах
дурын «бүх tenant-ийг харах» горим (BYPASSRLS role, `tenant_id = '*'`, tenant-гүй token-ийг API хүлээж авах)
нэг алдаагаар бүх харилцагчийн өгөгдлийг задлах эрсдэлтэй.

## Шийдвэр
1. **Тусдаа танин баталгаажуулалт — Keycloak realm `nomada-staff`** (харилцагчийн `gps` realm-ээс тусдаа):
   client `gps-admin`, audience `gps-admin-api`. Realm-ийн бодлогоор MFA (TOTP/WebAuthn) заавал, нууц үгийн
   бодлого хатуу, бүртгэл зөвхөн админ үүсгэнэ (self-registration-гүй). Харилцагчийн token (`gps` realm)
   staff API-д хэзээ ч хүчинтэй биш, эсрэгээр ч — issuer, audience хоёулаа өөр.
2. **Тусдаа API гадаргуу — `/admin/v1/*`**, ижил кодын сангаас тусдаа entry point (`api/src/admin-main.ts`,
   тусдаа порт). Production-д зөвхөн дотоод сүлжээ/VPN-ээр (docs/05: «админ консол зөвхөн VPN/bastion-оос»),
   нийтийн ingress-д огт гарахгүй. Харилцагчийн API (`main.ts`) admin модулийг ачаалахгүй.
3. **Ажилтны бүртгэл ба эрх — PostgreSQL `platform` schema** (tenant_id-гүй, RLS-гүй, харин харилцагчийн
   `gps_app` огт хандахгүй): `platform.staff` (idp_subject, email, role, status), `platform.audit_log`
   (хэн, хэзээ, үйлдэл, tenant, объект, шалтгаан, өмнөх/дараах утга; **зөвхөн INSERT**, UPDATE/DELETE эрхгүй;
   docs/05-ын дагуу дараа нь Object Lock руу экспортлоно). Үүрэг → эрх нь кодонд тогтмол жагсаалт
   (`super_admin`, `support`, `finance`, `installer`), «deny by default».
4. **Сангийн хандалт — BYPASSRLS-гүй тусдаа role.** Login `gps_admin_api` → NOLOGIN `gps_platform`.
   `gps_platform` нь tenant-ийн хүснэгтэд **шууд эрхгүй**; зөвхөн `platform` schema-ийн `SECURITY DEFINER`
   функцуудыг дуудна. Функц бүр: (a) `p_staff_id`-ийн үүрэг тухайн үйлдлийг зөвшөөрөхийг шалгана,
   (b) хамрах tenant/объектыг аргументаар хатуу авна (`tenant_id`-гүй ерөнхий хайлт байхгүй),
   (c) нэг transaction-д `platform.audit_log`-д бичнэ. Ингэснээр SQLi эсвэл кодын алдаа ч функцийн
   зөвшөөрсөн үйлдлээс хэтрэхгүй. ADR-0008-ын session lockdown `gps_admin_api`-д мөн адил хамаарна.
5. **ClickHouse — tenant-гүй өгөгдөлд тусдаа хэрэглэгч** `gps_admin`: `undecoded_packets`-д зөвхөн
   `SELECT`, `positions`/`raw_packets` зэрэг tenant-ийн хүснэгтэд эрхгүй (харилцагчийн түүх рүү «хэрэглэгчээр
   нэвтрэх»-ээр л, тэр нь доорх 7).
6. **Эхний хэрэгжүүлэлт — танигдаагүй төхөөрөмж** (M08 P1):
   - `GET /admin/v1/unknown-devices` (`support`, `installer`, `super_admin`): ClickHouse-оос IMEI бүрээр
     протокол, сүүлийн IP, анх/сүүлд холбогдсон цаг, оролдлогын тоо (30 хоног — хүснэгтийн TTL); одоо
     бүртгэгдсэнийг `platform.registered_identifiers(text[])`-ээр хасна.
   - `POST /admin/v1/unknown-devices/{identifier}/assign` (`support`, `super_admin`): `platform.assign_device(
     staff, tenant, unit, identifier, protocol, model_id, reason)` — `devices`-д мөр (одоогийн trigger-ууд
     `device.registry`-д outbox бичнэ → gateway секундэд хүлээж авна), audit.
7. **«Хэрэглэгчээр нэвтрэх» (дэмжлэг)** — энэ ADR-д загвар л: шалтгаан заавал, хугацаа ≤ 1 цаг, зөвхөн унших,
   tenant-ийн эзэнд харагдах audit. Хэрэгжүүлэлт тусдаа PR (M09).

## Хувилбарууд (татгалзсан шалтгаантай)
- **BYPASSRLS-тэй admin role.** Хамгийн хялбар, гэхдээ ганц SQLi/алдаа бүх tenant-ийг задална; RLS-ийн
  баталгаа (ADR-0005) admin замд алга болно. Татгалзав.
- **Ижил `gps` realm-д `platform_admin` realm role + харилцагчийн API-д admin endpoint.** Харилцагчийн
  token-ийн замтай нэг guard, нэг ingress — role claim-ийн алдаа/буруу тохиргоо privilege escalation болно;
  харилцагчийн realm-ийн админ (ирээдүйд дилер) ажилтан үүсгэж чадах эрсдэл. Татгалзав.
- **Тусгай «platform» tenant.** Танигдаагүй төхөөрөмж tenant-гүй; олон tenant-ийг хамрах үйлдэлд tenant
  context-ийг солих шаардлагатай болж ADR-0008-ын хаалтыг тойрно. Татгалзав.
- **Тусдаа сервис/репо.** Илүү хүчтэй тусгаарлалт, гэхдээ одоогийн багт хоёр кодын сан, хоёр CI. Тусдаа
  entry point + порт + ingress нь эхлэлд хангалттай; ачаалал/багийн хэмжээ өсвөл салгана.

## Үр дагавар
- Хэрэгжүүлэлтийн дараалал: (1) `platform` schema, role, staff/audit хүснэгт, local `nomada-staff` realm,
  admin entry point + guard; (2) танигдаагүй төхөөрөмжийн жагсаалт; (3) оноох; (4) DLQ жагсаалт; дараа нь
  M09-ийн бусад хуудас.
- Админ үйлдэл бүр шинэ `SECURITY DEFINER` функц шаардана — удаан ч аюулгүй; функц бүрт сангийн тест
  (эрхгүй үүрэг 42501, audit мөр, tenant хэтрэхгүй) заавал.
- Local-д хоёр realm, хоёр порт (API :3100, admin :3200). Демо ажилтан зөвхөн local realm-д.
- Production-д MFA, VPN, Object Lock-ийн audit экспорт нь Шат 1-ийн «Аюулгүй байдал» мөрийн хэсэг.
