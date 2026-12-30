# GPS хяналтын систем — Claude Code-ийн заавар

20,000+ (100k хүртэл тэлэх) тээврийн хэрэгслийг GPS төхөөрөмжөөр хянах multi-tenant SaaS. Үндэсний дата төвд (DC1 + DC2) байрлана. UI болон бүх хэрэглэгчийн текст **монгол хэлээр** (en, ru нэмэлт).

## Ажил эхлэхийн өмнө
- Ямар модуль дээр ажиллаж байгаагаа тодорхойлж, **зөвхөн** холбогдох файлыг унш: `docs/modules/Mxx-*.md`, `docs/phases/phase-N.md`.
- Бүх баримтыг нэг дор бүү уншаарай. Бүтцийн тойм нь доорх хүснэгтэд байна.
- Шийдвэр өөрчлөх бол эхлээд `docs/adr/`-д шинэ ADR бич. Нэгэнт гарсан ADR-ийг засахгүй, орлох шинэ ADR бичнэ.

| Хэрэгтэй үед | Файл |
|---|---|
| Ерөнхий шийдвэрүүд | docs/00-overview.md |
| Өрсөлдөгчдийн судалгаа | docs/01-competitor-research.md |
| Архитектур, ачаалал, стек | docs/02-architecture.md |
| Төхөөрөмж, протокол | docs/03-device-protocols.md |
| Сервер, DC2 | docs/04-infrastructure.md |
| Аюулгүй байдал | docs/05-security.md |
| Нөөцлөлт, DR | docs/06-backup-dr.md |
| Tenant, эрх, тариф, админ | docs/07-tenancy-billing-admin.md |
| Модулиуд (30) | docs/modules/README.md → Mxx файл |
| Үе шатууд | docs/phases/README.md → phase-N.md |
| Хэрэгсэл, токен хэмнэлт | docs/08-dev-tooling.md |
| Эрсдэл, нээлттэй асуулт | docs/09-risks-open-questions.md |
| Agent-ууд, загварын сонголт | docs/10-agents-and-models.md |
| Тест, release, ажиглалт, осол | docs/11-engineering-practices.md |
| DLQ, replay, схем, NAT, DR-ийн төхөөрөмж | docs/12-pipeline-reliability.md |
| Гадны хамаарал, хууль, onboarding | docs/13-operations-and-business.md |
| Код бичих стандарт, lint, тестийн босго | docs/14-coding-standards.md |
| Хурдны төсөв, тохиргоо (Netty, Kafka, ClickHouse, RLS, газрын зураг) | docs/15-performance.md |
| Гадны интеграц: public API, webhook, feed, MQTT, ретрансляци | docs/16-integration-api.md |
| Local орчин: `make dev-up`, профайл, WSL, порт, seed, симулятор | docs/17-local-development.md |
| SLO, анхааруулгын дүрэм, самбар (`make dev-monitoring`); осол: `infra/runbooks/incident.md` | docs/18-slo.md |
| Нэр томъёо | docs/glossary-mn.md |

## Стек (ADR-аар баталсан)
- Телеметрийн зам: **Java 21 + Netty** gateway (Traccar decoder, Apache 2.0) → **Kafka** → **Kafka Streams** → ClickHouse / Valkey / Centrifugo
- Бизнес API: **TypeScript (NestJS)**, OpenAPI. Сан: **PostgreSQL 17 + PostGIS** (RLS)
- Телеметрийн сан: **ClickHouse**. Кэш: **Valkey**. Realtime: **Centrifugo**. Нэвтрэлт: **Keycloak**
- Вэб: **Next.js + React + TS**, MapLibre GL + deck.gl, shadcn/ui. Мобайл: **React Native (Expo)**

## Repo бүтэц (monorepo)
```
gateway/    Java — TCP/UDP, decoder, ACK, команд
stream/     Java — Kafka Streams: шүүлтүүр, мэдрэгч, аялал, геозон, дүрэм
api/        TS/NestJS — tenant, эрх, тариф, логистик, тайлан
web/        Next.js — харилцагчийн вэб: мониторинг, тохиргоо
admin-web/  Next.js — манай ажилтны админ вэб (зөвхөн дотоод сүлжээ, ADR-0024)
release/    nginx + Node/TS — шинэ хувилбарыг цөөн байгууллагаас эхлүүлж, алдаанд буцаана (ADR-0041)
status/     Node/TS — нийтийн төлөвийн хуудас, үндсэн системээс тусад нь байрлана (ADR-0028)
mobile/     Expo — жолооч, суурилуулагч, менежер
schemas/    Protobuf (телеметр) + OpenAPI — бүх модулийн гэрээ
db/         PostgreSQL + ClickHouse migration (dbmate, цэвэр SQL), RLS шалгалт
infra/      Helm, Argo CD, Terraform/Ansible
tools/      Хөгжүүлэлтийн хэрэгсэл: simulator/ (Java — төхөөрөмжийн симулятор, туршилтын sink)
fixtures/   Төхөөрөмжийн жинхэнэ hex пакет (протокол бүрээр)
docs/       Энэ баримтууд
```
Модуль бүр өөрийн богино `CLAUDE.md`-тэй (команд, дүрэм, «юу хийхгүй»).

## Хэзээ ч зөрчихгүй дүрэм
1. Асуулга бүр `tenant_id` + unit ACL-ээр шүүгдэнэ. Шинэ endpoint-д `/tenant-isolation-review` skill-ийг ажиллуул.
2. Төхөөрөмжид ACK-ийг зөвхөн Kafka-д `acks=all` бичигдсэний дараа явуулна. Түүхий параметрийг хэзээ ч хаяхгүй.
3. Цагийг UTC-ээр хадгалж, хэрэглэгчийн бүсээр харуулна (UTC+8, баруун аймгууд UTC+7).
4. Тооцоолол `device_time`-аар хийгдэнэ. Хоцорсон мессеж ирэхэд тухайн хоногийг дахин тооцдог байх ёстой.
5. Production сан, нууц түлхүүрийг AI хэрэгсэл, MCP-д хэзээ ч бүү холбо.
6. UI текстийг i18n түлхүүрээр бичнэ. Монгол нэр томъёог `docs/glossary-mn.md`-ээс авна.
7. Бойлерплейтийг codegen-оор үүсгэнэ (OpenAPI → TS client, Protobuf → Java/TS), гараар бүү бич.
8. Өөрчлөлтийг жижиг, зорилтот байлгана. Хэрэгцээгүй бол файлыг бүхэлд нь дахин бичихгүй.
9. PostgreSQL-д зөвхөн `withTenant()`-аар (transaction + `set_config(..., true)`) хандана. Энгийн `SET` хориотой — pooler-оор tenant дамжина.
10. Гадагш дуудлага бүр timeout-той. Халуун зам, схем, асуулга өөрчилбөл `docs/15-performance.md`-ийн төсөвтэй тулга.

## Local орчин
`make dev-doctor` → `make dev-up` (эсвэл `dev-up-telemetry`) → `make dev-seed` → `make dev-sim`. API санд зөвхөн PgBouncer-оор (6432) холбогдоно. Production өгөгдлийг local руу хэзээ ч татахгүй.

## Ажлын урсгал
Plan mode → `Explore` (haiku) → хөгжүүлэгч agent (sonnet, worktree, TDD) → `test-runner` (haiku) → `code-reviewer` (sonnet) [+ `critical-reviewer`/`security-auditor` (opus) чухал замд] → merge → `docs-keeper`. Тест, лог, том гаралтыг үндсэн session-д бүү уншаарай — agent-д даалга. Sonnet 2 удаа амжилтгүй бол Opus-оор дахин. Дэлгэрэнгүй: docs/10-agents-and-models.md. Ажил солигдоход `/clear`.
