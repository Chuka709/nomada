# Шат 0 — Суурь ба баталгаажуулалт

## Шийдвэр ба гэрээ
- [ ] 5 жилийн TCO: өөрсдөө бүтээх vs Wialon Local / Navixy On-Premise — **эзэмшигч: бизнес (хэрэглэгч)**, 2026-12-16. Кодын ажил үүнээс хамаарахгүй.
- [ ] Хуульчийн дүгнэлт: гадаад дахь шифрлэсэн нөөц, жолоочийн хувь хүний мэдээлэл → `docs/06-backup-dr.md` (A/B/C хувилбар) — **эзэмшигч: бизнес (хэрэглэгч)**, 2026-12-16. Кодын ажил үүнээс хамаарахгүй.
- [ ] Үндэсний дата төвтэй гэрээ: VM (dedicated host, NVMe, overcommit-гүй), нөөцлөлт, DBA SLA (ClickHouse/Kafka хамрах эсэх) — **хостинг хойшлогдсон (2026-12-16)**: бүх шатыг эхлээд local-д жижигрүүлж баталгаажуулна.
- [ ] DC2-ийг сонгох, 7 хоногийн latency хэмжилт (RTT < 2 мс) — **хостинг хойшлогдсон (2026-12-16)**: бүх шатыг эхлээд local-д жижигрүүлж баталгаажуулна.
- [ ] Операторуудтай хувийн APN, IP блок, домэйн — **эзэмшигч: бизнес (хэрэглэгч)**, 2026-12-16. Кодын ажил үүнээс хамаарахгүй.
- [x] ADR 0001–0005-ыг батлах — 2026-12-16-нд 0001–0014 бүгдийг баталсан

## Судалгаа
- [x] Суурилуулсан төхөөрөмжийн загвар, тоо, давтамж → протоколын тэргүүлэх дараалал
  - Одоогийн системийн экспорт (2026-12-16, 7 141 unit; давтамж экспортод алга — бодит пакетаас тогтооно):

    | # | Протокол (gateway) | Загварууд | Unit | % |
    |---|---|---|---|---|
    | 1 | `teltonika` ✅ | FMB920 (4 322), FMB125, FM1100, FMB120, FMA120, FMB900, FM1125, FMB001, FMU125, FM1120, FMB630, FM1110, FM1010, FMB010 | 5 133 | 71.9 |
    | 2 | `gps103` ✅ | GPS103-B (1 574), GPS306, Coban GPS303-C | 1 583 | 22.2 |
    | 3 | **тодорхойгүй** | NaviFleet ET100 | 177 | 2.5 |
    | 4 | `meitrack` ✅ | T1, MVT380, MVT340, MD522S, T366G | 97 | 1.4 |
    | 5 | `wialon` ✅ | Wialon IPS, WiaTag | 65 | 0.9 |
    | 6 | `fifotrack` ✅ | A300, A100 | 43 | 0.6 |
    | 7 | **тодорхойгүй** | ASC (+ ASC test) | 39 | 0.5 |
    | 8 | `jt600` ❌ | Jointech GP4000 | 4 | 0.1 |

  - Gateway-ийн протоколууд 96.9%-ийг хамарна. GT06, H02, Ruptela экспортод алга — хэрэгжсэн ч тэргүүлэхгүй.
  - Дараагийн алхам: NaviFleet ET100 ба ASC ямар протокол ашигладгийг тогтоох (бодит hex пакет), Teltonika-ийн хуучин FM11xx (Codec 8) ба GPS103-B-ийн бодит пакет.
- [ ] Загвар бүрээс жинхэнэ hex пакет → `fixtures/<protocol>/` — дараалал: Teltonika FMB920, GPS103-B, NaviFleet ET100, Meitrack T1, Wialon IPS, Fifotrack A300, ASC

## Инженерийн суурь
- [ ] Monorepo, CI/CD, GitOps, модуль бүрийн `CLAUDE.md`, `.mcp.json`, skill-үүд (`docs/08-dev-tooling.md`)
- [x] `schemas/`: Protobuf телеметр + OpenAPI ноорог (багуудын гэрээ)
- [x] Төхөөрөмжийн симулятор: Teltonika, GT06, Wialon IPS (+ H02, GPS103, Ruptela); хар хайрцаг хоослох, reconnect шуурга, хоцорсон, эвдэрсэн пакет — `tools/simulator/`. 100k холболтыг гарц шалгуурын тестээр батална.
- [x] Прототип: gateway → Kafka → stream → ClickHouse/Valkey → Centrifugo → туршилтын газрын зураг — `make dev-sim-map`
  - [x] Gateway: 6 протокол, ACK нь Kafka-д `acks=all` бичигдсэний дараа, ADR-0009 — `gateway/`
  - [x] Stream: dedupe, байршлын чанарын шүүлтүүр (үсрэлт/хурд/хүрээ), ClickHouse `positions`, Valkey сүүлийн төлөв, ADR-0010 — `stream/`
  - [x] Centrifugo-д tenant-ийн суваг руу publish (`units:<tenant>`, тусдаа consumer group) — `stream/`
  - [x] Туршилтын газрын зураг (MapLibre, Valkey-с эхний төлөв + Centrifugo)
    - [x] Суурь газрын зургийн tile сервер (PMTiles, хэв маяг, фонт; local nginx :8082) — `infra/local/tiles/`, `make dev-map`
    - [x] Хэрэглэгч, үүрэг (RBAC), unit ACL — `users`, `roles`, `app.visible_unit_ids`; seed-д үүрэг бүрийн хэрэглэгч
    - [x] Keycloak realm (demo хэрэглэгч, `tenant_id` claim) + API-ийн JWT guard (`GET /v1/me`)
    - [x] API: эхний төлөв — `GET /v1/states` (Valkey, tenant + unit ACL)
    - [x] API: Centrifugo-гийн токен — `POST /v1/realtime/token` (бүх unit → `units:<tenant>`, бүлгийн эрх → `groups:<tenant>:<group>`; ADR-0011: outbox → relay → `unit.groups` → stream)
    - [x] `web/`: Next.js, MapLibre суурь зураг (PMTiles, 3D) — `/map`
    - [x] `web/`: нэвтрэлт — Keycloak PKCE сервер талд (BFF), HttpOnly cookie, `/api/v1/*` proxy
    - [x] `web/`: машины давхарга (`/v1/states` → store → `setData`, кадр тутамд нэг удаа)
    - [x] `web/`: Centrifugo-гийн шинэчлэлийг багцлах (1 сек тутам нэг `upsert`, хуучин цэгийг үл тооно)

## Гарц шалгуур
- [ ] 100k хиймэл төхөөрөмж, 10 сек давтамж, 24 цаг, 0 алдагдал, p99 < 2 сек — **хостинг хойшлогдсон (2026-12-16)**: бүх шатыг эхлээд local-д жижигрүүлж баталгаажуулна. Local: 6,000 бичлэг/сек төсөвтөө, 10,000/сек алдагдалгүй боловч саатал нь компьютерт багтаагүй (docs/15, 2026-12-25)
- [ ] Reconnect шуургианыг даасан — *local: 30,000 төхөөрөмж 3.1 сек-д, алдагдалгүй (`make dev-load`, docs/15, 2026-12-25); 100k серверт*
- [ ] DC1 → DC2 шилжилт < 30 мин — **хостинг хойшлогдсон (2026-12-16)**: бүх шатыг эхлээд local-д жижигрүүлж баталгаажуулна.
- [ ] Анхны сэргээх туршилт амжилттай — **хостинг хойшлогдсон (2026-12-16)**: бүх шатыг эхлээд local-д жижигрүүлж баталгаажуулна. Local сэргээх туршилт — Шат 1

## Нягтлалтаар нэмэгдсэн
- [ ] Гадны хамаарлууд: SMS gateway, FCM/APNs гарах зам, SMTP, geocoding/tile/routing self-host (`docs/13`)
- [ ] Хууль: үйлчилгээний нөхцөл, DPA, тусгай зөвшөөрлийн шаардлага байгаа эсэх — **эзэмшигч: бизнес (хэрэглэгч)**, 2026-12-16. Кодын ажил үүнээс хамаарахгүй.
- [ ] Орчнууд (local compose, ci, staging), CI pipeline, feature flag, hook-ууд (`docs/11`)
- [x] DLQ, schema registry + `buf breaking`, канар төхөөрөмж, trace id (`docs/12`)
  - Gateway `raw.undecoded`, stream `stream.dlq` + `dlq-replay` (`stream/CLAUDE.md`), `buf breaking` CI-д, `trace_id` gateway → ClickHouse.
  - Schema registry: Шат 0–1-д runtime registry ашиглахгүй — `buf breaking` + monorepo codegen хангалттай; дахин харах нөхцөлтэй (ADR-0014).
  - Канар: `simulator canary` / `make dev-canary` — бичлэг → ACK → `/v1/states`-д харагдах, `/metrics` :9402. Production-д (DC-ээс гадуур, confidential client, 30 хоног ≥ 99.9%) — Шат 1.
- [ ] Төхөөрөмжийн лаборатори, загвар бүрийн тохиргооны профайл (домэйн + нөөц сервер)
- [x] Прототипт chaos тест: broker, primary сан унагах — `make dev-chaos` (local, 1 broker). ACK авсан бичлэг алдагдаагүй; Kafka-гийн дараа Kafka Streams гацсаныг watchdog-оор засав. Олон broker/DC-ийн хувилбар → гарц шалгуурын орчинд
- [ ] Операторын NAT timeout-ыг хэмжиж Teltonika профайл (ping, backup server = DC2, TLS) тогтоох
- [ ] Жолоочийн зөвшөөрлийн маягт (гадагш дамжуулалтыг оруулах эсэх) — хуульч — **эзэмшигч: бизнес (хэрэглэгч)**, 2026-12-16. Кодын ажил үүнээс хамаарахгүй.

## Код, найдвартай байдал, хамгаалалт, хурд (2026-11-13)
- [x] CI-д заавал: Error Prone + NullAway, ArchUnit, typescript-eslint strict, RLS шалгах скрипт (`docs/14`) — бүгд CI-д ажилладаг (gateway/stream, api/web, `make db-check`); ArchUnit: `gateway/src/test/.../ArchitectureTest.java`. GitHub-ийн «required check» тохиргоо private repo-гийн үнэгүй багцад боломжгүй — төлбөртэй багц эсвэл public болоход идэвхжүүлнэ.
- [x] `withTenant()` + PgBouncer transaction mode-ийн прототип; tenant дамжихгүйг тестээр батлах (`docs/15`) — `api/src/db/with-tenant.ts`, `api/test/int/`
- [x] Хурдны төсвийн метрикүүдийг прототипт суулгах; Kafka producer, ClickHouse codec/багцын хэмжилт — Prometheus `/metrics` (gateway :9400, stream :9401; `docs/15`), хэмжилт `docs/15` «Kafka», «ClickHouse»; координатын codec → ADR-0013 (санал). Клиентийн `device_time → render` — вэбийн RUM (Шат 1)
- [ ] Gateway: epoll, ZGC, idle шалгалтын хоёр хувилбарыг 100k холболтод харьцуулах — *Generational ZGC асаасан (30k-д харьцуулсан, docs/15)*
- [x] Газрын зураг: MapLibre symbol layer vs deck.gl — 20k/100k хөдөлгөөнт цэгээр хэмжиж ADR бичих (ADR-0012: MapLibre хэвээр, `/dev/map-bench`)
- [ ] Image гарын үсэг (Cosign, түлхүүр Vault-д) + Kyverno policy; дотоод proxy registry
- [x] Эвдрэлийн үеийн зан төлөвийн хүснэгтийг (`docs/12`) chaos тестээр нэг нэгээр шалгах — Kafka, ClickHouse, Valkey, Centrifugo, PostgreSQL. Зөрүү 2: вэбийн 10 сек polling, Valkey-гүй үеийн ClickHouse нөөц — тус тусын PR-аар

## Интеграц (2026-11-13)
- [x] ADR 0006 батлах (2026-12-16); `schemas/`-д public `/v1` OpenAPI-ийн ноорог (нөөцийн каталог, `docs/16`) — `schemas/openapi/v1/`
- [ ] Анхны харилцагчдаас: ямар системтэй (ERP/TMS/BI/өөр GPS платформ) холбох хэрэгцээтэйг асуух — **эзэмшигч: бизнес (хэрэглэгч)**, 2026-12-16. Кодын ажил үүнээс хамаарахгүй.
- [ ] Төрийн/даатгалын системд заавал дамжуулах үүрэг, протокол (EGTS гэх мэт) байгаа эсэх — **эзэмшигч: бизнес (хэрэглэгч)**, 2026-12-16. Кодын ажил үүнээс хамаарахгүй.

## Local орчин ба объект сан (2026-11-13)
- [x] `infra/local/compose.yaml`-ийг жинхэнэ компьютер (Windows 11 + WSL2, 16/32 GB) дээр асааж шалгах; image-ийг digest-ээр бэхлэх
- [x] `scripts/dev/seed.sh`, `simulate.sh`, `test-int.sh`; onboarding ≤ 30 мин (`docs/17`)
  - Хэмжилт (шинэ clone, Gradle кэшгүй, HDD): 31.5 мин; `test-int.sh`-ийн 2 алдаа, тестийн контейнерийн хязгаарыг зассан. SSD, шинэ volume-д ≤ 30 мин гэж тооцсон — docs/17 «Onboarding-ийн хэмжилт».
- [ ] ADR 0007 (батлагдсан 2026-12-16): дата төвөөс S3 + Object Lock үйлчилгээ асуух; Ceph RGW / SeaweedFS / RustFS-ийг Object Lock, pgBackRest, ClickHouse BACKUP-аар турших
