# Код бичих стандарт

Зорилго: алдааг хүн эсвэл agent уншиж олохоос өмнө **хэрэгсэл автоматаар барих**. Доорх бүх шалгалт CI-д заавал (required check) ажиллана. Орчин, тест, release-ийн ерөнхий урсгал: `docs/11-engineering-practices.md`.

## Бүх хэлэнд хамаарах дүрэм
- Гадагш гарах дуудлага бүр (HTTP, Kafka, сан, Valkey, SMS) **timeout-той**. Timeout-гүй дуудлага бол review-д буцаана.
- Алдааг чимээгүй залгихгүй: `catch` хийсэн бол лог + метрик, эсвэл дахин шидэх. Хоосон `catch` хориотой (lint).
- Лог нь бүтэцтэй JSON: `trace_id`, `tenant_id`, `unit_id`. Нууц үг, token, бүтэн IMEI-г логт бичихгүй (IMEI-ийн сүүлийн 4 орон).
- Тохиргоог эхлэхэд схемээр шалгана. Буруу тохиргоотой сервис **асахгүй** (fail fast).
- Давтагдаж болох үйлдэл бүр idempotent: Kafka consumer, webhook, төлбөрийн callback, команд илгээлт.
- Шинэ зан төлөв feature flag-ийн ард. Flag бүр эзэн, устгах огноотой.
- Цаг: UTC `Instant`/`timestamptz`. Мөнгө: бүхэл тоо (мөнгө), float хориотой. Зай: метр, хурд: км/ц гэж нэрэнд нь бич (`distance_m`, `speed_kmh`).
- Хамаарал нэмэхийн өмнө: тухайн багц registry-д үнэхээр байгаа, засвар үйлчилгээтэй, лиценз зөвшөөрөгдсөн эсэхийг шалга. Lockfile заавал commit хийнэ. (AI санал болгосон, оршдоггүй нэртэй багц суулгах эрсдэлээс хамгаална.)

## Java (gateway/, stream/)
| Хэрэгсэл | Юу барина |
|---|---|
| Error Prone + NullAway | Түгээмэл алдаа, null — compile үед |
| Spotless (google-java-format) | Формат — маргаангүй |
| ArchUnit | Давхаргын дүрэм: decoder нь Kafka/сан/сүлжээг дуудахгүй; event loop-д blocking дуудлагагүй |
| JUnit 5 + jqwik | Property тест: дурын байт → decoder унахгүй, зөвхөн алдаа буцаана |
| Jazzer (fuzz) | Decoder бүрийг CI-д шөнө бүр fuzz хийнэ |
| JMH | Халуун замын (decode, serialize) микро benchmark, regression > 10% бол CI улаан |
| PIT (mutation) | gateway-ийн ACK логик, stream-ийн аялал/геозон тооцоо — mutation score ≥ 70% |

Netty-ийн дүрэм:
- Event loop thread дээр blocking хийхгүй (сан, HTTP, `Thread.sleep`, `synchronized` доторх I/O). Удаан ажлыг тусдаа executor-т.
- `ByteBuf` бүрийг чөлөөлнө (`ReferenceCountUtil.release` эсвэл `SimpleChannelInboundHandler`). Тест, staging-д leak detection `PARANOID`, production-д `SIMPLE`.
- Decoder нь төлөвгүй (stateless) цэвэр функц: `bytes → List<Position>`. Fixture hex-ээр тест бичээгүй decoder merge хийгдэхгүй.
- Virtual thread-ийг event loop-ийн оронд ашиглахгүй. Зөвхөн blocking клиенттэй туслах ажилд, `synchronized` доторх blocking-оос зайлсхийнэ (JDK 21-д carrier thread-д «pin» болдог).

## TypeScript (api/, web/, mobile/)
- `tsconfig`: `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`.
- ESLint: `typescript-eslint` strict-type-checked. `any`, `@ts-ignore`, `no-floating-promises` зөрчил = алдаа.
- Хилийн бүх оролтыг runtime схемээр шалгана (HTTP body, query, webhook, env, Kafka мессеж). DTO-д зөвшөөрөгдсөн талбарыг **жагсааж** бичнэ — үл мэдэгдэх талбарыг хаяна (mass assignment-аас хамгаална).
- Санд хандах **ганц хаалга**: `withTenant(tenantId, fn)` — transaction нээж `set_config('app.tenant_id', …, true)` тавина. Үүнийг тойрсон шууд pool хэрэглээг lint дүрмээр хориглоно.
- ClickHouse асуулгыг зөвхөн `TelemetryRepository`-оор: `tenant_id` + зөвшөөрөгдсөн `unit_id` жагсаалт параметрээр заавал орно. Тэмдэгт мөр залгаж SQL үүсгэхгүй.
- Тест: Vitest/Jest + Testcontainers (жинхэнэ PostgreSQL, ClickHouse, Kafka). Санг mock хийхгүй. Stryker mutation: эрх, тариф, тооцооны модульд ≥ 70%.
- Web: Server Component анхдагч; газрын зургийн төлөв React state-д биш (store + MapLibre source). Bundle-ийн төсөв: `docs/15-performance.md`.

## SQL ба migration
- Expand → migrate → contract: нэг release-д багана устгах/нэр солихгүй. Migration бүр буцаах алхамтай.
- `tenant_id`-тэй хүснэгт бүр: `ENABLE` + `FORCE ROW LEVEL SECURITY`, `USING` болон `WITH CHECK` хоёулаа, `tenant_id`-аар эхэлсэн индекс. CI-д үүнийг шалгах скрипт (`information_schema`-аас) ажиллана.
- Том хүснэгтэд `CREATE INDEX CONCURRENTLY`, `lock_timeout` тавина.
- Шинэ асуулга бүрт `EXPLAIN (ANALYZE, BUFFERS)`-ийг staging-ийн бодит хэмжээтэй өгөгдөл дээр PR-д хавсаргана (p95 > 50 мс бол).

## Review ба PR
- PR ≤ 400 мөр өөрчлөлт (codegen-ийг тооцохгүй). Томыг хуваана.
- Conventional Commits; PR бүр модуль (`Mxx`) болон үе шатыг заана.
- Хамрах хүрээ: шинэ кодод мөрийн coverage ≥ 80%, гэхдээ **гол хэмжүүр нь mutation score** (чухал модульд).
- Тест улайвал тестийг сулруулж ногоолгохгүй. Тест өөрчлөх бол PR-д шалтгааныг бич.

## Agent-д зориулсан нэмэлт дүрэм
- TDD: эхлээд унах тест, дараа нь код. `fixtures/`-ийг agent өөрчлөхгүй (deny дүрэм).
- Lint/type алдааг `disable` тайлбараар нуухгүй — шалтгааныг зас.
- Гүйцэтгэлд нөлөөлөх өөрчлөлт (халуун зам, схем, индекс, асуулга) → `perf-engineer` agent, `docs/15-performance.md`-ийн төсөвтэй тулгана.
- Аюулгүй байдалд хамаатай өөрчлөлт (auth, эрх, команд, төлбөр, tenant) → `security-auditor` (opus).
