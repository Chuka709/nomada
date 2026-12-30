# Интеграц: API ба сервисээр өгөгдлийг гадагш өгөх, гаднаас авах

Зорилго: харилцагч өөрийн ERP, TMS, санхүү, BI, даатгал, төрийн систем эсвэл өөр GPS платформтой манай өгөгдлийг **найдвартай, эрхийн хяналттай** солилцох. Модуль: `docs/modules/M09-platform-admin.md` (каталог #27). Аюулгүй байдал: `docs/05-security.md`. Шийдвэр: `docs/adr/0006-public-api-integration.md`.

## Зарчим
1. **API-first**: вэб, мобайл маань гадны хэрэглэгчтэй **ижил** `/v1` API-г хэрэглэнэ. Тусдаа «дотоод API» байхгүй — тиймээс гадны API хэзээ ч хоцрохгүй.
2. Гадны хандалт бүр tenant + **unit бүлгийн хүрээ** + scope-оор хязгаарлагдана. Түлхүүр нь эзнийхээ эрхээс илүү эрхтэй байж болохгүй.
3. Гадны систем удаан/унасан байх нь манай мониторингид нөлөөлөхгүй (тусдаа worker, дараалал, хязгаар).
4. Юу ч алгасахгүй, давхардвал таних боломжтой: event бүр тогтвортой `event_id`, feed нь checkpoint-той.
5. Гадагш гарсан өгөгдөл бүр audit log-д: хэн (аль түлхүүр), хэзээ, ямар unit, ямар хугацааны өгөгдөл.

## Өгөгдөл солилцох 6 арга
| Арга | Чиглэл | Хэзээ хэрэглэх | Шат |
|---|---|---|---|
| **REST API** (pull) | Гадагш + дотогш | Хүсэлтээр мэдээлэл авах, бүртгэл үүсгэх/засах | P1 |
| **Webhook** (push) | Гадагш | Үйл явдал болмогц мэдэгдэх (геозон, анхааруулга, аялал дууссан, захиалгын төлөв) | P1 |
| **Feed** (checkpoint-той өөрчлөлтийн урсгал) | Гадагш | Байршил, аялал, event-ийг алгасалгүй синк хийх (BI, data warehouse) | P2 |
| **Stream**: MQTT, WebSocket | Гадагш | Бодит цагийн байршлыг тасралтгүй авах (диспетчерийн гадны дэлгэц, IoT платформ) | P2 |
| **Ретрансляци** (төхөөрөмжийн протоколоор дамжуулах) | Гадагш | Өөр GPS платформ, төрийн/даатгалын систем: Wialon IPS, Wialon Retranslator, EGTS, HTTP JSON | P2 |
| **Бөөн экспорт** (файл) | Гадагш | Өдөр/сарын өгөгдлийг CSV/Parquet-ээр S3/SFTP руу хуваарьт илгээх | P3 |

Kafka-аар шууд холбох (enterprise, дата төвд хамт байрлах харилцагч) — P3, хүсэлтээр.

## Нөөцийн каталог (юуг өгөх вэ)
Нөөц бүр **нэг машинаар** болон **бүлгээр/олноор** авах хоёр хэлбэртэй.

| Нөөц | Нэг машин | Бүлэг / олон машин | Шат |
|---|---|---|---|
| Машины бүртгэл (нэр, улсын дугаар, VIN, төрөл, бүлэг, custom талбар, `external_id`) | `GET /v1/units/{id}` | `GET /v1/units?group_id=&updated_since=` | P1 |
| Бүлэг | `GET /v1/groups/{id}` | `GET /v1/groups`, `GET /v1/groups/{id}/units` | P1 |
| Сүүлийн төлөв (байршил, хурд, чиглэл, асаалт, хаяг, мэдрэгчийн утга, холболтын төлөв, жолооч) | `GET /v1/units/{id}/state` | `GET /v1/states?group_id=` эсвэл `POST /v1/states/query {unit_ids[]}` | P1 |
| Явсан зам (түүхэн цэгүүд) | `GET /v1/units/{id}/track?from=&to=&simplify=` | `POST /v1/tracks/export` (асинхрон ажил → файл) | P1 / P2 |
| Аялал, зогсоол | `GET /v1/units/{id}/trips?from=&to=` | `GET /v1/trips?group_id=&from=&to=` | P1 |
| Мэдрэгч (түлш, температур, CAN) — утга ба түүх | `GET /v1/units/{id}/sensors`, `…/sensors/{sid}/series` | `POST /v1/sensors/query` | P2 |
| Түлш: цэнэглэлт, алдагдал, зарцуулалт | `GET /v1/units/{id}/fuel-events` | `GET /v1/fuel-events?group_id=` | P2 |
| Үйл явдал, анхааруулга | `GET /v1/alerts/{id}` | `GET /v1/alerts?unit_id=&rule_id=&severity=`; хүлээн авах `POST /v1/alerts/acknowledge` | P1 |
| Геозон (GeoJSON), POI | `GET /v1/geofences/{id}` | `GET /v1/geofences`; үүсгэх/засах `POST/PATCH` | P1 |
| Геозоны оролт/гаралтын түүх | `GET /v1/units/{id}/geofence-visits` | `GET /v1/geofence-visits?geofence_id=` | P2 |
| Жолооч, жолооч–машины оноолт, жолоодлогын үнэлгээ | `GET /v1/drivers/{id}` | `GET /v1/drivers`, `GET /v1/driver-assignments` | P2 |
| Засвар үйлчилгээ, гүйлт, мото цаг | `GET /v1/units/{id}/maintenance` | `GET /v1/maintenance?group_id=&due=` | P2 |
| Захиалга, маршрут, ETA, хүргэлтийн баталгаа | `GET /v1/orders/{id}` | `GET/POST /v1/orders`, `POST /v1/orders/batch` | P2 |
| Тайлан | — | `POST /v1/reports/runs` → `GET /v1/reports/runs/{id}` → `…/tables/{table}`, `…/file?format=xlsx\|csv` (ADR-0020; одоогоор зөвхөн хэрэглэгчийн token-оор, хэрэгжсэн) | P1 |
| Төхөөрөмж, команд | `POST /v1/units/{id}/commands` (тусгай scope + 2 дахь баталгаа) | Бөөн команд байхгүй (эрсдэлтэй) | P2 |
| Хэмжигдэхүүний нэгтгэл (өдрийн гүйлт, ажилласан цаг, сул зогсолт) | `GET /v1/units/{id}/daily?from=&to=` | `GET /v1/daily?group_id=&from=&to=` | P2 |

Хязгаар: нэг хүсэлтэд зам ≤ 31 хоног / 1 машин; олон машин, урт хугацаа бол асинхрон экспорт. Жагсаалтын хуудас ≤ 1000 мөр.

## Гэрээ, формат
- JSON, UTF-8, gzip. Цаг: ISO 8601 UTC (`2026-11-13T02:15:00Z`); tenant-ийн цагийн бүсийг тусдаа талбараар. Нэгж: метр, км/ц, литр, °C — талбарын нэрэнд (`speed_kmh`); хэрэглэгчийн сонгосон миль, галлон API, webhook-д нөлөөлөхгүй (ADR-0035).
- ID: UUID. Обьект бүрт харилцагчийн өөрийн **`external_id`** (ERP-ийн код) хадгалж, түүгээр хайж болно (`GET /v1/units?external_id=`).
- Байршил: `{lat, lon}` WGS84; геозон, зам: GeoJSON сонголттой (`Accept: application/geo+json`).
- Хуудаслалт: cursor (`?after=`), хариуд `next_cursor`. `OFFSET` байхгүй.
- Талбар сонгох: `?fields=`; холбоотой өгөгдөл: `?include=driver,group`.
- Алдаа: RFC 9457 `application/problem+json`, тогтвортой `code`, `trace_id`.
- Бичих хүсэлт: `Idempotency-Key` header заавал (давтан илгээхэд давхардахгүй).
- Хувилбар: `/v1`. Нэмэлт өөрчлөлт (шинэ талбар) эвдрэл биш. Эвдэх өөрчлөлт = `/v2`; хуучныг ≥ 12 сар дэмжиж, `Deprecation`/`Sunset` header + changelog-оор мэдэгдэнэ. CI-д OpenAPI diff эвдрэлийг хориглоно.

## Нэвтрэлт ба эрх
| Төрөл | Хэнд | Онцлог |
|---|---|---|
| **API түлхүүр** (service account) | Харилцагчийн өөрийн систем | Scope-ууд, **зөвшөөрөгдсөн unit бүлгүүд**, IP жагсаалт, дуусах хугацаа, нэр/тайлбар. Зөвхөн үүсгэх үед нэг удаа харагдана, hash-аар хадгална. Солих (rotation): хуучин+шинэ 7 хоног зэрэг хүчинтэй |
| **OAuth 2.0 client credentials** (Keycloak) | Түнш програм, олон tenant-д үйлчлэх интегратор | Богино хугацааны token; tenant эзэн зөвшөөрөл өгнө, хэзээ ч цуцалж болно |
| **Хуваалцах холбоос** (locator) | Түр зочин (хүлээн авагч, харилцагч) | Нэг/цөөн машин, хугацаатай, зөвхөн байршил; API биш |

Scope-ийн жишээ: `units:read`, `states:read`, `tracks:read`, `trips:read`, `sensors:read`, `events:read`, `events:write`, `geofences:write`, `drivers:read` (**хувь хүний мэдээлэл — тусдаа**), `orders:write`, `commands:send`, `webhooks:manage`, `reports:run`.

Дүрэм: түлхүүр үүсгэгчийн эрхээс хэтрэхгүй; `commands:send` нь MFA-тай админаар тусад нь идэвхжинэ; «хувийн горим»-ын (ажлын бус цаг) өгөгдөл API-аар **гарахгүй**; түлхүүр 90 хоног ашиглагдаагүй бол автоматаар идэвхгүй.

**Одоо ажиллаж буй нь** (ADR-0021 §8, 5-р PR): түлхүүрийг `X-API-Key` толгойд өгнө; scope: `units:read` (машин, бүлэг), `states:read` (сүүлийн төлөв), `tracks:read` (явсан зам), `trips:read` (аялал, зогсолт), `events:read` (анхааруулга), `geofences:read`, `orders:read`, `orders:write` — бусад endpoint түлхүүрт хаалттай (403 `api_key_not_supported`). Бүлгээр хязгаарласан түлхүүр тэр бүлгийн (дэд бүлэгтэй) машин, анхааруулгыг л харна; геозон байгууллагад нийтлэг тул бүгд харагдана. Анхааруулгад хүлээн авсан, хариуцсан ажилтны нэр, тайлбар орно. Санд зөвхөн SHA-256, цуцалсан түлхүүр захиалгын түүхэнд нэрээр үлдэнэ. Тохиргоо → «API түлхүүр»; тэндээс өдөр тутмын хүсэлт, алдааны шалтгааныг харна. IP жагсаалтыг шууд холбогдсон хаягаар шалгана; load balancer-ийн цаана ажиллуулах бол `TRUSTED_PROXIES`-д хаягийг нь заавал өгнө.
```bash
curl -X POST "$API/v1/orders/batch" -H "X-API-Key: $NOMADA_KEY" -H 'content-type: application/json' \
  -d '{"items":[{"external_id":"TMS-1042","customer":"Номин","dropoff":{"address":"БЗД, 26-р хороо","location":{"lat":47.91,"lon":106.95}}}]}'
```
```bash
curl "$API/v1/states?limit=1000" -H "X-API-Key: $NOMADA_KEY"                       # бүх машины сүүлийн байршил
curl "$API/v1/units/$UNIT/track?from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00Z" -H "X-API-Key: $NOMADA_KEY"
curl "$API/v1/trips?from=2026-12-01T00:00:00Z&to=2026-12-03T00:00:00Z&kind=trip&limit=1000" -H "X-API-Key: $NOMADA_KEY"  # бүх машины аялал
```
Аялал, зогсолтыг тайлангийн дүрмээр цэгүүдээс тооцдог, хадгалдаггүй. Өдөр бүр татахдаа сүүлийн 48 цагийг давхцуулж, `open_start: false`, `end_at`-тай мөрийг `id`-аар нэмж шинэчилнэ: цонхны ирмэгт тасарсан аялал дараагийн таталтад бүтнээрээ ирнэ. Хожуу ирсэн мэдээлэл аяллыг хувааж, нийлүүлж болох тул өмнө авсан, энэ удаа ирээгүй `id`-г тухайн цонхоос хасна. 48 цагаас урт зогсолтод (амралтын өдөр г.м.) илүү урт цонх өгнө (≤ 31 хоног).
Байршлыг 10 секундээс ойр асуух шаардлагагүй: нэг `/v1/states` хүсэлт ≤ 1000 машин буцаана. Хуудас бүрийн `next_cursor`-ыг `after`-аар үргэлжлүүлнэ.

Түлхүүрээр захиалга нэмнэ, засна, цуцална. «Хүргэсэн»-ийг зөвхөн хүн тэмдэглэнэ; замд гарсны дараа хаяг, ачааг өөрчлөх, цуцлахад 409 (багцад 422, мөрийн `index`-тэй).

## Хязгаарлалт (rate limit, quota)
- **Одоо:** түлхүүр бүрд 10 секундэд 100, байгууллагын бүх түлхүүрт нийлээд 200 хүсэлт; замын түүх, аялал (`tracks:read`, `trips:read`) үүнээс гадна нийлээд 20 ба 40 (Valkey; ажиллахгүй бол процесс бүр өөрөө тоолно). Тарифаар ялгах нь M09 тарифтай хамт.
- Түлхүүр бүрээр болон tenant-аар token bucket; тарифаас хамаарна (`docs/07`). Эхлэх утга: Суурь 5 хүсэлт/сек, Парк 20, Логистик 50; tenant-ийн нийлбэр ×2.
- Хариуд `RateLimit-Limit/Remaining/Reset`; хэтэрвэл `429` + `Retry-After`.
- Хүнд endpoint (зам, мэдрэгчийн цуваа, экспорт) тусдаа, бага хязгаартай; зэрэг ажиллах асинхрон ажил ≤ 3/tenant.
- Өдрийн өгөгдлийн квот (мөрөөр) — нэг харилцагч ClickHouse-ийг дүүргэхээс сэргийлнэ (`docs/15` tenant quota). **Одоо:** вэб, түлхүүр хоёрт нийлээд, хэтэрвэл `429` `history_quota`.

## Webhook
- Бүртгэл: URL (зөвхөн HTTPS), event төрлүүд, unit бүлгийн шүүлтүүр, нууц түлхүүр.
- Event-үүд: `geofence.entered/exited`, `alert.triggered/resolved`, `trip.started/completed`, `unit.online/offline`, `fuel.refill/drain`, `maintenance.due`, `order.status_changed`, `driver.assigned`, `unit.created/updated`.
- Гарын үсэг: `X-Signature: t=<timestamp>,v1=HMAC-SHA256(secret, t + "." + body)`; хүлээн авагч 5 минутаас хуучныг татгалзана (replay хамгаалалт).
- Хүргэлт: **at-least-once**, дараалал баталгаагүй → payload-д `event_id`, `occurred_at`, `sequence` (unit тус бүрээр). 2xx биш/10 сек timeout бол экспоненциал backoff-оор 24 цаг дахин оролдоно; дараа нь DLQ.
- Удаа дараа унавал (жишээ нь 3 хоног) автоматаар түр зогсоож эзэнд мэдэгдэнэ.
- UI: хүргэлтийн лог (хүсэлт, хариу, хугацаа), гараар дахин илгээх, туршилтын event илгээх.
- Хоцорсон мессежээс үүссэн event `late: true` тэмдэгтэй (дүрэм №4).
- Аюулгүй байдал: egress proxy, дотоод IP хориотой (SSRF, `docs/05` API7).

**Одоо ажиллаж буй нь** (ADR-0019 §7, `notify` процесс; бусад event `integration.events`-ээр дараа нэмэгдэнэ): `alert.triggered`, `alert.resolved`, `webhook.test`, мөн захиалгын `order.status_changed`, `order.arrived`, `order.delivered` (ADR-0021 §8). Аль үйл явдлыг авахаа webhook бүрд `events`-ээр сонгоно. Байгууллагын бүх машинаар, түвшний шүүлтүүртэй; удирдах эрх — `users.manage` ба бүх машиныг харах. Байршлыг зөвхөн `include_location` асаасан үед илгээнэ. Redirect дагахгүй. `X-Event-Id` толгой = `event_id`. 24 цагт хүрээгүй бол `failed` болж бүртгэлд үлдэнэ, гараар дахин илгээнэ.
```json
{"event_id": "…", "type": "alert.triggered", "occurred_at": "2026-12-22T06:05:00.000Z", "sequence": 1797919501234567, "late": false,
 "alert": {"id": "…", "rule_id": "…", "rule_name": "Хурд", "severity": "warning", "started_at": "…", "fired_at": "…", "ended_at": null, "max_speed_kmh": 96, "sensors": [], "message": null},
 "unit": {"id": "…", "name": "Машин 001", "plate_number": "1234УБА"}}
```
Мэдрэгчийн хязгаарын дүрэмд `sensors` нь `[{"name": "Тэжээлийн хүчдэл", "kind": "voltage", "unit": "В", "op": "below", "limit": 22, "value": 21.4}]`. `value` нь хязгаараас хамгийн их хазайсан утга тул `alert.resolved`-д `alert.triggered`-ийнхээс өөр байж болно.

`message` нь дүрмийн өөрийн текст (`{unit} машин {place} орчимд {speed} км/ц явж байна`), анхааруулга үүсэх мөчид бөглөсөн; дүрэмд текст байхгүй бол `null`. `alert.resolved`-д ижил хэвээр.

Маршрут хоцрох мэдэгдэлд (M07) дүрэм байхгүй тул `rule_id` нь `null`, `rule_name`-д мэдэгдлийн бичвэр ирнэ.

Захиалгын мэдээнд харилцагчийн нэр, утас, хаяг, тэмдэглэл **орохгүй** (ADR-0021 §6); шаардлагатай бол `GET /v1/orders/{id}`-ээр уншина. `order.arrived`-д `stop` нь `pickup` эсвэл `dropoff`, `source` нь `device` (GPS) эсвэл `user`:
```json
{"event_id": "…", "type": "order.status_changed", "occurred_at": "2026-12-23T04:10:00.000Z", "sequence": 1797998401234567, "late": false,
 "order": {"id": "…", "number": 1042, "external_id": "TMS-1042", "status": "delivered", "previous_status": "in_progress", "attempt": 1, "reason": null},
 "unit": {"id": "…", "name": "Машин 001", "plate_number": "1234УБА"}, "source": "user"}
```

## Feed (алгасахгүй синк)
`GET /v1/feed/{type}?cursor=` — `type`: `positions`, `trips`, `events`, `fuel-events`, `units`. Хариу: өгөгдөл + `next_cursor`. Cursor-оо хадгалсан хэрэглэгч тасалдсаны дараа яг үргэлжлүүлнэ. Хоцорч ирсэн (хар хайрцгийн) өгөгдөл feed-д **ирсэн дарааллаар** орно — `device_time` болон `server_time` хоёулаа байна. Хадгалалт: 7 хоног (түүнээс хуучныг REST-ээр).

## Stream
- **MQTT** (EMQX эсвэл адил broker, TLS): `v1/{tenant}/units/{unit_id}/state`, `…/events`. Түлхүүр бүрийн ACL зөвшөөрөгдсөн unit-үүдээр. QoS 1. Зөвхөн subscribe (гаднаас publish = оролтын протокол, `docs/03`).
- **WebSocket** (Centrifugo): API token-оор tenant/бүлгийн сувагт бүртгүүлнэ — вэбтэй ижил суваг.
- Stream нь «сүүлийн үеийн» өгөгдөл; түүхийг нөхөхөд feed/REST.

## Ретрансляци (өөр систем рүү дамжуулах)
- Протокол: Wialon IPS, Wialon Retranslator, EGTS, манай HTTP JSON. Unit тус бүрээр эсвэл бүлгээр идэвхжүүлнэ; хүлээн авагч талын ID-г (`external_id`/IMEI) тохируулж болно.
- Юу илгээх: түүхий параметр + **тооцоолсон мэдрэгчийн утга** (сонголтоор).
- Хүлээн авагч унавал: unit бүрээр дараалалд хадгалж (≤ 7 хоног) сэргэхэд дарааллаар нь гүйцээнэ; түүхийг хугацаа зааж дахин илгээх боломж.
- Төлөв, хоцрогдол, алдааг UI-д харуулна; tenant бүрт ретрансляторын тоо тарифаар.

## Дотогш (гаднаас өгөгдөл авах)
- Захиалга/маршрут (TMS, ERP) — `POST /v1/orders/batch`, upsert `external_id`-аар.
- Жолооч, машины бүртгэл (HR, хөрөнгийн систем) — upsert.
- Түлшний картын гүйлгээ → түлшний тайлантай тулгах (`POST /v1/fuel-transactions`).
- Өөр платформын байршил — HTTP/MQTT JSON оролтын протокол (`docs/03`).
- Импорт бүр dry-run горимтой (`?validate_only=true`), мөр бүрийн алдааг буцаана.

## Хөгжүүлэгчийн туршлага
- OpenAPI 3.1 — эх сурвалж нь `schemas/`. Баримт: вэбийн `/developers`, нэвтрэлтгүй, монгол, англи, орос; жишээ бүр curl, TypeScript, Python. Scalar/Redoc-ийн
  оронд өөрийн хуудас: CSP-г сулруулахгүй, 301 үйлдлээс зөвхөн `x-api-key-scope`-той нь гарна. `/developers/openapi.json` — Postman, SDK үүсгэгчид.
- **Sandbox tenant**: симуляторын машинуудтай, бодит өгөгдөлгүй туршилтын орчин + Postman collection.
- SDK: OpenAPI-аас үүсгэсэн TypeScript, Python (гараар бичихгүй).
- Changelog, статус хуудас, түлхүүр бүрийн хэрэглээний статистик (хүсэлт, алдаа, хязгаарт хүрсэн тоо).

## Архитектур
```
alerts (сан) ──alert_deliveries──▶ notify процесс ──▶ webhook, и-мэйл, Telegram   (хэрэгжсэн)
API (NestJS) ──outbox──▶ Kafka: integration.events ──▶ webhook-dispatcher (worker)
stream (Kafka Streams) ─▶ Kafka: positions.enriched ──▶ feed-writer (ClickHouse/Valkey stream)
                                                    ├─▶ mqtt-bridge ─▶ MQTT broker
                                                    └─▶ retranslator (Java, gateway-ийн encoder-ууд)
```
- Бизнес event-ийг **transactional outbox**-оор (сангийн transaction-тай хамт) гаргана — event алдагдахгүй.
- Dispatcher, bridge, retranslator нь мониторингийн замаас тусдаа consumer group, тусдаа pod. Tenant бүрийн дараалал тусдаа: нэг харилцагчийн удаан сервер бусдыг саатуулахгүй.
- Public API-ийн өмнө API gateway (rate limit, түлхүүр шалгалт, OpenAPI-аас гадуурх замыг хаах).

## Хууль, гэрээ
- Өгөгдлийг гуравдагч этгээдэд дамжуулахыг **tenant эзэн** шийднэ (мэдээлэл хариуцагч нь тэд); манай үйлчилгээний нөхцөл, DPA-д тусгана.
- Жолоочийн хувь хүний мэдээлэл (`drivers:read`) болон гадаад улс дахь хүлээн авагч руу дамжуулах тохиолдолд мэдээллийн эзний зөвшөөрлийн шаардлагыг UI-д анхааруулж, баталгаажуулалт авна (`docs/13`). Эцсийн шаардлагыг хуульч батална.
- Төрийн/даатгалын системд заавал дамжуулах үүрэг байгаа эсэх — нээлттэй асуулт (`docs/09`).

## Хурд, найдвартай байдлын зорилт
| Хэмжүүр | Зорилт |
|---|---|
| `GET /v1/states` 20k unit (хуудаслалтаар) | p95 < 300 мс / хуудас |
| `GET /v1/units/{id}/track` 1 өдөр | p95 < 300 мс |
| Webhook: event → эхний оролдлого | p95 < 5 сек |
| MQTT/feed хоцрогдол | p99 < 3 сек |
| Public API-ийн хүртээмж | 99.9% |

## Хүлээн авах шалгуур
- [ ] Бүлгээр хязгаарласан түлхүүр өөр бүлгийн машиныг **ямар ч** endpoint, webhook, MQTT, feed-ээр авч чадахгүй (автомат тест).
- [ ] Webhook хүлээн авагчийг 1 цаг унтраахад event алдагдахгүй, сэргэхэд бүгд хүргэгдэнэ; давхардлыг `event_id`-аар танина.
- [ ] Feed-ийг cursor-оор 24 цаг уншихад ClickHouse-ийн мөрийн тоотой яг таарна (хоцорсон өгөгдөлтэй).
- [ ] Ретрансляцийн хүлээн авагч 6 цаг унахад дарааллаар гүйцээнэ.
- [ ] Удаан webhook хүлээн авагчтай tenant бусад tenant-ийн хүргэлтийн хугацаанд нөлөөлөхгүй.
- [ ] OpenAPI-д эвдэх өөрчлөлт оруулсан PR CI-д унана.
- [ ] Түлхүүр бүрийн хандалт audit log-д бүртгэгдэнэ.

## Өрсөлдөгчдөөс авсан санаа
| Санаа | Эх сурвалж | Манайд |
|---|---|---|
| Token-ийг эрхийн туг болон тодорхой unit-үүдээр хязгаарлах | Wialon | Scope + unit бүлгийн хүрээ |
| Cursor-той feed endpoint | Samsara, Geotab | `/v1/feed/{type}` |
| Kafka руу шууд урсгал, хүлээн авагч унахад нөхөх | Samsara | MQTT/feed P2, Kafka P3 |
| Ретрансляцид түүхий + тооцоолсон мэдрэгчийн утга | Wialon | Сонголтоор |
| API sandbox + Postman collection | Navixy | Sandbox tenant |
| Хэрэглэгч/IP-ээр хүсэлтийн хязгаар | Navixy, Samsara | Түлхүүр + tenant, тарифаар |
