# ADR-0015: Төхөөрөмж рүү GPRS команд — PostgreSQL дахь дараалал, Kafka-аар бүх gateway руу, хариуг төхөөрөмжөөр нь холбох
- Төлөв: санал
- Огноо: 2026-12-16
- Нэмэлт: ADR-0002 (Kafka), ADR-0003 (Traccar decoder), ADR-0005 (RLS), ADR-0011 (outbox → Kafka загвар). M08 «GPRS
  команд», docs/03 «Хоёр чигийн холбоо», docs/05 (MFA, audit, rate limit).

## Нөхцөл
M08 [P1]: «GPRS команд: байршил асуух, тохиргоо унших; илгээсэн/хүлээн авсан төлөв». [P2]: хөдөлгүүр унтраах
(2 дахь баталгаа, MFA, зөвхөн хөдөлгөөнгүй үед), гаралт, SMS, тайлан/аудит.

Одоогийн байдал:
- Gateway олон instance-тай байна (docs/02); төхөөрөмж аль нэгэнд нь TCP-ээр холбогдсон. Ямар instance гэдгийг
  API мэдэхгүй. Gateway PostgreSQL-д хандахгүй (зөвхөн Kafka `device.registry`).
- Traccar upstream (`d49e5f2`)-д манай 8 протокол бүгдэд `*ProtocolEncoder` бий. Encoder-ийн дэмждэг төрөл:
  Teltonika / GT06 — `custom`, `engineStop/Resume` (Teltonika: Codec 12 текст, жишээ нь `getgps`, `getver`);
  GPS103 — `positionSingle`, `custom`, …; Meitrack — `positionSingle`, `custom`, …; Ruptela — `getVersion`,
  `configuration`, `custom`, …; Wialon — `identification`, `rebootDevice`, …; H02 — `positionPeriodic`, …;
  Fifotrack — `custom`. Shim-д `RuptelaProtocolEncoder` (хэсэг) ба хоосон `CommandsManager` л бий.
- Ихэнх протокол хариундаа **командын ID агуулдаггүй** (Teltonika Codec 12, GT06 0x15, текст протоколууд):
  хариу нь «энэ төхөөрөмжийн сүүлийн командын хариу» гэдгээр л холбогдоно. Traccar-ийн decoder хариуг
  `Position`-ий `result` атрибутаар гаргадаг.
- Төхөөрөмж ихэвчлэн байнга холбогдсон биш (унтах горим, GSM тасалдал): команд холбогдох хүртэл хүлээх ёстой.

## Шийдвэр
1. **Эх сурвалж — PostgreSQL `device_commands`** (RLS, tenant_id): `id`, `unit_id`, `device_id`,
   `device_identifier`, `protocol`, `type`, `payload` (jsonb), `status`, `created_by`, `created_at`,
   `expires_at` (анхдагч 24 цаг, ≤ 7 хоног), `sent_at`, `responded_at`, `response` (текст ≤ 4 KB), `error`.
   Төлөв: `queued → sent → responded`, эсвэл `failed` / `expired` / `cancelled`. Мөр устгахгүй — энэ нь
   аудитын түүх (M08 [P2] тайлан үүн дээр).
2. **API `POST /v1/units/{id}/commands`** (`commands.send` + unit ACL). Төрлийг **загварын сан**
   (`device_models.commands`, #60) эсвэл протоколын whitelist-ээс шалгана; `custom` текст зөвхөн
   загварын санд байгаа командаар (чөлөөт текст P2-т, админд). Төхөөрөмж бүрт **нэг л идэвхтэй команд**
   (`queued`/`sent`) — хариуг холбоход заавал (дээрх «ID-гүй хариу»). Rate limit: unit бүрт минутад 6.
   Мөр + `outbox` (`topic = device.commands`, түлхүүр `device_identifier`) нэг transaction-д.
   `GET …/commands` (түүх), `DELETE …/commands/{id}` (queued-ийг цуцлах).
3. **Kafka `device.commands`** (`nomada.device.v1.DeviceCommand`: id, tenant, identifier, protocol, type,
   attributes, expires_at). **Gateway-ийн instance бүр бүх partition-ийг уншина** (instance бүр өөрийн
   consumer group, эхлэхдээ сүүлийн 7 хоногоос) — команд хаана хүрэхийг мэдэх шаардлагагүй.
   Instance бүр санах ойд identifier → хүлээгдэж буй команд хадгална (хугацаа дуусвал хаяна).
4. **Илгээх:** төхөөрөмж тухайн instance-д холбогдсон бол шууд, үгүй бол холбогдмогц (Traccar-ийн
   `CommandsManager.readQueuedCommands` — decoder нэвтрэлтийн дараа дууддаг — ба манай DeviceResolver)
   Traccar encoder-оор кодлоод бичнэ. **Kafka-д `sent` үр дүн `acks=all` бичигдсэний дараа** сокет руу бичнэ
   (давхар илгээлтээс хамгаалах, docs/12-ын ACK зарчимтай ижил).
5. **Kafka `device.command.results`** (`DeviceCommandResult`: command_id, status, at, response/error).
   Instance бүр энэ topic-ийг ч уншиж, өөр instance-ийн илгээсэн командыг санах ойгоос хасна (төхөөрөмж
   instance хооронд шилжихэд давхар илгээхгүй). Хариу: илгээсний дараах эхний `result` атрибуттай мессеж
   (≤ 5 мин) → `responded`; хугацаанд хариугүй бол `sent` хэвээр (Codec 12 командыг төхөөрөмж хүлээн авсан ч
   хариулахгүй байж болно).
6. **Үр дүнг PostgreSQL-д буцаах:** stream-ийн шинэ `command-status` sink (`gps_relay` шиг тусгай role,
   зөвхөн `app.apply_command_result()` `SECURITY DEFINER` функцийг дуудах эрхтэй — төлөвийн шилжилтийг
   функц шалгана, хуучин төлөв рүү буцахгүй). Төлөв өөрчлөгдөхөд Centrifugo-гийн хэрэглэгчийн сувагт мэдэгдэнэ
   (P2; P1-д клиент `GET` дахин асууна).
7. **Аюулгүй байдал:** P1-ийн төрлүүд зөвхөн **унших** (байршил асуух, хувилбар/тохиргоо унших). Төлөв
   өөрчилдөг командууд (хөдөлгүүр, гаралт, тохиргоо бичих, дахин ачаалах) — P2-т, docs/05-ын дагуу
   step-up MFA (Keycloak ACR), 2 дахь баталгаа ба «хөдөлгөөнгүй үед» шалгалттай; тэр хүртэл API тэдгээрийг
   хүлээж авахгүй. `commands.send` эрхтэй хэрэглэгчид MFA бүртгэлийг Keycloak-д заавал болгох нь (docs/05)
   P1-ийн тусдаа ажил.

## Хувилбарууд (татгалзсан шалтгаантай)
- **Төхөөрөмж → instance холболтын бүртгэл (Valkey) + instance бүрийн topic/RPC.** Илүү бага уншилт, гэхдээ
  бүртгэл хоцорч/зөрөх (reconnect, instance унах) үед команд алга болно; шинэ хамаарал (gateway → Valkey),
  instance-ийн ID-ийг удирдах. Командын урсгал бага (секундэд хэдхэн) тул бүх instance-д түгээх нь хямд.
  Татгалзав; ачаалал өсвөл дахин авч үзнэ.
- **Gateway API/PostgreSQL-ээс дарааллыг шууд уншина.** Gateway-д сан ба tenant-ийн бүх өгөгдөлд хандах эрх
  өгнө (ADR-0003-ын «gateway зөвхөн Kafka»-г эвдэнэ), сан унахад төхөөрөмжийн урсгалд хамаарал нэмэгдэнэ.
  Татгалзав.
- **`device.commands`-ыг compacted болгож санах ойн дараалал болгох.** Tombstone-ийн дараалал, хугацаа
  дуусалтыг Kafka-д удирдах нь төвөгтэй; эх сурвалж нь PostgreSQL хэвээр. Энгийн retention (7 хоног) хангалттай.
- **Нэг төхөөрөмжид олон зэрэг команд.** ID-гүй хариуг аль командынх гэдгийг тогтоох боломжгүй. Татгалзав.

## Үр дагавар
- Хэрэгжүүлэлт 4 PR: (1) сан + API (queued/cancel, outbox), (2) proto + gateway-ийн encoder shim ба илгээлт
  (Teltonika, GT06, GPS103, Meitrack-аас эхлэн, fixture-тай), (3) stream-ийн `command-status` sink,
  (4) вэбийн командын цонх. Протокол бүрийн encoder-ийг `traccar/upstream.txt`-д нэмж shim-ээр compile хийнэ.
- Хариуг ID-гүйгээр холбодог тул хариу хоцорч ирвэл буруу командад оноогдох эрсдэл бага ч бий — нэг
  идэвхтэй команд, 5 минутын цонхоор хязгаарлана; хариуны түүхий пакет `raw.packets`-д хадгалагдана.
- Instance бүр бүх командыг уншина: N instance × командын урсгал. 100k төхөөрөмж, өдөрт 10k команд байхад ч
  өчүүхэн.
- Kafka-д `sent` бичигдсэний дараа сокет руу бичих тул Kafka унавал команд илгээгдэхгүй (fail closed) —
  `queued` хэвээр, хугацаа дуусвал `expired`.
- Бодит төхөөрөмжгүйгээр encoder-ийг Traccar-ийн unit test-ийн жишээ байтаар шалгана; симулятор Codec 12-ийн
  хариуг үүсгэж e2e-д ашиглана. Бодит FMB920/GT06N-ээр шалгах нь Шат 1-ийн канар ажил.
