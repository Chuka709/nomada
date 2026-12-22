# Гүйцэтгэл ба хурд

Зарчим: **таамгаар биш хэмжилтээр**. Доорх тохиргоонууд эхлэх утга; шат 0-ийн ачааллын тестээр баталгаажуулж, өөрчилбөл энэ файлыг шинэчилнэ. Эх сурвалж: `docs/sources.md` («Гүйцэтгэл, найдвартай байдал, хамгаалалт» хэсэг).

## Хурдны төсөв (төхөөрөмж → дэлгэц, p99 < 2 сек)
| Алхам | Төсөв (p99) | Хэмжих метрик |
|---|---|---|
| Gateway: хүлээн авах → decode → Kafka ack → төхөөрөмжид ACK | 150 мс | `gateway_ack_latency` |
| Kafka → stream боловсруулалт (шүүлтүүр, мэдрэгч, геозон, дүрэм) | 300 мс | consumer lag (сек), `stream_process_latency` |
| Stream → Valkey + Centrifugo publish | 100 мс | `publish_latency` |
| Centrifugo → browser → зураг дээр | 500 мс | клиентийн `device_time → render` |
| Нөөц | ~950 мс | |

| Асуулга | Төсөв (p95) |
|---|---|
| Сүүлийн төлөв (20k unit, нэг tenant) | 200 мс (Valkey) |
| Явсан зам: 1 машин, 1 өдөр | 300 мс |
| Явсан зам: 1 машин, 30 өдөр | 1.5 сек (багасгасан цэгээр) |
| Тайлан: 500 машин, 1 сар | 5 сек (урьдчилан нэгтгэсэн хүснэгтээс) |
| API-ийн энгийн CRUD | 100 мс |
| Вэб: LCP | 2.5 сек; газрын зураг 20k цэгтэй 60 fps |

Төсөв хэтэрвэл release зогсоно (шөнийн perf тест, `docs/11`).

Prometheus-ийн нэр (gateway `:9400/metrics`, stream `:9401/metrics`): `gateway_ack_latency_seconds`, `stream_process_latency_seconds`, `stream_publish_latency_seconds{sink}`, `stream_consumer_lag_records{group}`. Stream-ийн хоцрогдол gateway хүлээн авснаас тоологддог тул bucket нь хуримтлагдсан төсөв (0.45 / 0.55 / 2 сек). Клиентийн `device_time → render` хараахан хэмжигдээгүй (вэбийн RUM, Шат 1).

## Gateway (Java 21 + Netty)
- Linux дээр native **epoll** transport, `PooledByteBufAllocator` (анхдагч). Олон холболтод direct memory, pool-ийн хэрэглээ, ByteBuf leak, GC pause, `ChannelOutboundBuffer`-ийн хуримтлал, event loop-ийн блоклогдсон хугацаа, task queue-ийн уртыг хянана.
- `IdleStateHandler` холболт бүрт scheduled task үүсгэдэг: олон холболт + урт timeout хослол санах ойг дүүргэсэн тохиолдол бичигдсэн. Тиймээс idle шалгалтыг холболт бүрээр биш **нэг wheel timer**-ээр багцалж хийх хувилбарыг прототипт харьцуулна.
- GC: Generational ZGC (`-XX:+UseZGC -XX:+ZGenerational`, JDK 21). Heap-ийг `-Xms = -Xmx`. Баталгаажуулах: 100k холболттой 24 цагийн тестэд pause < 5 мс.
- Linux: `nofile` ≥ 1M, `net.core.somaxconn`, `tcp_max_syn_backlog`, TCP санах ойн хязгаар, ephemeral port; conntrack-ийг LB/node дээр хэмжээлэх. Утгуудыг Ansible-д код болгож хадгална.
- Reconnect шуурга: accept rate limit + IMEI бүрийн backoff; Kafka удааширвал `autoRead=false`-оор уншихыг зогсооно (төхөөрөмж өөрийн санах ойд хадгална).

## Kafka
| Тохиргоо | Утга | Тайлбар |
|---|---|---|
| `acks` | `all` | Өөрчлөхгүй (дүрэм №2) |
| `enable.idempotence` | `true` | Дахин оролдлогод давхардалгүй |
| `min.insync.replicas` | 2 (RF=3) | `acks=all` нь үүнгүйгээр зөвхөн leader-т бичихтэй адил болж болно |
| `unclean.leader.election.enable` | `false` | Өгөгдөл алдахаас сэргийлнэ |
| `batch.size` / `linger.ms` | 64–128 KB / 5–10 мс | ACK-ийн саатлыг ≤ 10 мс нэмнэ, дамжуулах чадлыг олон дахин өсгөнө |
| `compression.type` | `lz4` (эсвэл `zstd`) | Прототипт CPU/хэмжээг харьцуулж сонгоно |
| `delivery.timeout.ms` | 120000 | Хэтэрвэл gateway ACK өгөхгүй, төхөөрөмж дахин илгээнэ |

Partition: `unit_id` түлхүүр, 64–128 partition-оос эхэлнэ (`docs/02`-той нэг) (дараа нэмэхэд түлхүүрийн дараалал алдагдахыг тооцож эхнээс нь нөөцтэй).

**Хэмжилт (Шат 0, 2026-12-16):**
- Бодит `telemetry.decoded` мессеж (дундаж key + value 392 байт) ашигласан.
- Producer-ийн record batch-ийг Kafka-гийн өөрийн `MemoryRecordsBuilder`-ээр үүсгэж, wire дээрх хэмжээг хэмжсэн.
- Багц нэг partition-ийн дараалсан бичлэгүүдээс бүрдэнэ. Багц ба шахалтын харьцаа дискнээс хамаарахгүй.

| Багц дахь бичлэг | none, байт/бичлэг | lz4 | zstd |
|---|---|---|---|
| 1 | 462 | 440 | 422 |
| 4 | 416 | 157 | 143 |
| 16 | 405 | 76 | 60 |
| 64 | 403 | 54 | 38 |
| 256 | 403 | 49 | 29 |

- **Шахалт зөвхөн багц том үед ажилладаг.** Producer нь partition бүрд тусдаа багц үүсгэдэг.
  - 100k төхөөрөмж × 10 сек = 10k бичлэг/сек. Gateway-ийн 3 instance, 64 partition гэвэл instance бүр
    partition бүрт ≈ 52 бичлэг/сек явуулна.
  - `linger.ms=5`-ийн үед багцад ≈ 0.3 бичлэг орно, бодитоор 1 бичлэг. Тиймээс шахалт бараг үр дүнгүй:
    ≈ 440 байт/бичлэг, ≈ 4.4 MB/с, RF=3-тай бол ≈ 13 MB/с.
  - Local-д ч мөн адил: `kafka_producer_batch_size_avg` 392 байт, `compression_rate_avg` 0.91.
- **Дүгнэлт:** энэ ачаалал брокерт хөнгөн тул тохиргоо **хэвээр** (`lz4`, `linger.ms=5`). Учир нь:
  - `linger.ms`-ийг 50 мс болговол багц ≈ 2.6 бичлэг болж, ≈ 2 дахин хэмнэнэ. Гэхдээ ACK-ийн 150 мс-ийн төсвөөс
    50 мс-ийг зарцуулна.
  - `zstd` нь 1 бичлэгтэй багцад ердөө 4 %-иар бага.
- **Дахин харах нөхцөл:** брокерийн дискний бичилт эсвэл сүлжээ хязгаарт хүрвэл. Метрик:
  `kafka_producer_batch_size_avg`, `kafka_producer_compression_rate_avg` (gateway `/metrics`).

## ClickHouse
- **Codec** (багана бүрт): `device_time` → `DoubleDelta, ZSTD(1)`; `lat/lon/speed/voltage` зэрэг float → `Gorilla, ZSTD(1)`; одометр, мото цаг зэрэг өсдөг тоолуур → `Delta, ZSTD(1)` (эсвэл `T64`); төлөв, протокол, загвар → `LowCardinality(String)`. Delta/DoubleDelta-г Gorilla-тай хослуулахгүй (давхардсан, анхдагчаар хориотой).
- **Insert**: sink нь багцалж бичнэ — ≥ 10,000 мөр эсвэл 1 сек тутам. Нэг мөрийн insert хориотой («too many parts»). `async_insert`-ийг зөвхөн багцлах боломжгүй жижиг бичигчид, тэгэхдээ **`wait_for_async_insert=1`**-тэй (0 бол алдаа чимээгүй алга болно).
  - **Хэмжилт** (Шат 0, local): серверийн `query_duration_ms`, `positions`-ийн бүтэн мөр.

    | Багц | Нэг insert | Мөр бүрт |
    |---|---|---|
    | 1k | 8–14 мс | ≈ 10 мкс |
    | 10k | 32–69 мс | ≈ 3–7 мкс |
    | 100k | ≈ 285 мс | ≈ 2.8 мкс |

    Insert бүр нэг part үүсгэнэ. 10k мөр/сек ачаалалд 10k-ийн багц нь секундэд 1 insert (≈ 50 мс CPU) хийнэ.
    1k-ийн багц бол секундэд 10 part болж, merge-ийн дарамт 10 дахин нэмэгдэнэ. Тиймээс «≥ 10k эсвэл 1 сек»
    тохиргоо зөв. Цаг нь HDD (5400 rpm) дээр хэмжсэн, хэмжээ ба part-ийн тоо дискнээс хамаарахгүй.
- **Координатын codec** (ADR-0013, санал): `lat/lon`-ийг Int32 ×10⁷ + `Delta, ZSTD(1)` болгох. Ингэвэл мөр
  бүрт 0.6 байт эзэлнэ, одоогийн Gorilla 5.8 байт. Бусад float `Gorilla`/`ZSTD` хэвээр.
- **Бусад том багана** (2026-12-16, 170k мөр):
  - `trace_id`: 10.5 байт/мөр. `FixedString(16)` болгоход 10.2 байт, ялгаа бага (санамсаргүй утга).
  - `packet_id`: 8.3 байт/мөр.
  - `dedupe_hash`: 7.9 байт/мөр, шахагддаггүй.
  - Санамсаргүй ID шахагддаггүй тул эдгээрийг өөрчлөхгүй.
- **Хяналт**: partition тус бүрийн идэвхтэй part > 100 бол анхааруулга, 300-д insert татгалзана. `DelayedInserts`, merge-ийн хоцрогдол Grafana-д.
- **Урьдчилсан нэгтгэл**: аялал, өдрийн хураангуй, тайлангийн суурийг materialized view-ээр (`AggregatingMergeTree`); өөр эрэмбээр хайх асуулгад projection. Хоцорсон мессеж MV-ийн хуучин bucket-ийг өөрчилдөг — энэ нь дүрэм №4-тэй (тухайн хоногийг дахин тооцох) нийцнэ.
- **Асуулга**: `SELECT *` хориотой; `tenant_id, unit_id, device_time` шүүлтүүр заавал; tenant бүрт `max_execution_time`, `max_memory_usage`, `max_rows_to_read` quota — нэг хэрэглэгчийн хүнд тайлан бусдыг удаашруулахгүй.
- Урт хугацааны замыг серверт цэг багасгаж (LTTB эсвэл Douglas–Peucker) буцаана: дэлгэцэнд 1 сая цэг илгээхгүй.

## PostgreSQL + RLS
- Policy-д ашигласан багана бүр индекстэй (`tenant_id` тэргүүтэй нийлмэл индекс). Индексгүй бол sequential scan.
- Policy доторх функцийг `(select fn())` гэж боож нэг удаа тооцуулна (InitPlan) — мөр бүрт дуудагдахаас сэргийлнэ. Мөрийн утгаас хамаардаг функцэд хэрэглэхгүй.
- Аппын асуулгад `tenant_id` шүүлтүүрийг **бас** бичнэ: RLS бол хамгаалалт, шүүлтүүр бол хурд.
- Аппын role нь хүснэгтийн эзэн биш, `BYPASSRLS`/superuser биш. `FORCE ROW LEVEL SECURITY` заавал. `USING` + `WITH CHECK` хоёулаа.
- **PgBouncer transaction mode** + `set_config('app.tenant_id', $1, true)` (= `SET LOCAL`). Энгийн `SET` нь холболттой хамт дараагийн хэрэглэгчид **дамжина** — tenant алдагдах эрсдэл. PgBouncer ≥ 1.21 (`max_prepared_statements`) ашиглана.
- Тайлан, жагсаалтын уншилтыг replica руу; `statement_timeout` (API 5 сек, тайлан 60 сек), `idle_in_transaction_session_timeout`.
- Хуудаслалт: keyset (`WHERE id > $last`), `OFFSET` биш.

## API ба кэш
- Valkey: сүүлийн төлөв (unit бүр hash), эрхийн ACL кэш (TTL 60 сек + өөрчлөлтөд invalidate), rate limit.
- N+1 хориотой: жагсаалтын endpoint бүр асуулгын тоог тестээр баталгаажуулна.
- Хүнд ажил (тайлан, экспорт, backfill) → дараалал + worker; HTTP хүсэлт дотор хийхгүй. Экспортыг stream-ээр.
- HTTP: gzip/br, ETag, `Cache-Control` (tile, статик), HTTP/2.

## Вэб (Next.js + MapLibre)
- Машиныг HTML marker-аар **биш** symbol/circle layer-аар (GPU). 10k+ цэгт кластер; 100k+ бол серверийн кластер + vector tile.
- Сонгох/hover-ийг `feature-state`-ээр (өгөгдлийг дахин `setData` хийлгүй). Байршлын шинэчлэл: бүтэн `setData` 1 Гц — `updateData` (diff) нь хэмжилтэд давуу талгүй (ADR-0012).
- Хөдөлгөөнт (машин) ба хөдөлгөөнгүй (геозон, POI) давхаргыг тусдаа source-т.
- WebSocket шинэчлэлийг багцална: `requestAnimationFrame`/1 сек тутам нэг `setData`; зөвхөн дэлгэцэнд харагдаж буй (viewport) unit-ийн сувагт бүртгүүлнэ.
- 2025 оны нэг харьцуулсан судалгаанд MapLibre GL JS том өгөгдөл дээр Mapbox GL JS-ээс удаан гарсан. Тиймээс шат 0-д **өөрийн өгөгдлөөр** (20k/100k хөдөлгөөнт цэг) хэмжиж, хүрэхгүй бол машины давхаргыг deck.gl-д шилжүүлнэ (ADR). **Хэмжсэн (ADR-0012):** 20k-д MapLibre circle layer 54.7 fps (суурь 56), deck.gl шаардлагагүй; 100k-д клиентийн бүтэн шинэчлэл хангалтгүй → viewport/серверийн кластер. Дахин хэмжих: `/dev/map-bench?engine=geojson|diff&n=20000`.
- Bundle: эхний ачаалалд ≤ 250 KB gzip JS (газрын зургийг lazy load); хүснэгтийг виртуалчилна (20k мөр).

## Мобайл
- Байршлыг багцалж илгээх (хөдөлгөөнгүй үед зогсоох), offline дараалал, зургийг шахах. Батерейны зорилт: 8 цагийн ээлжид ≤ 15%.

## Regression-оос хамгаалах
- PR: JMH (decoder), асуулгын тоо, bundle хэмжээ.
- Шөнө бүр: staging-д 20k симулятор 1 цаг — хурдны төсвийн хүснэгтийг бүхэлд нь шалгана.
- Release бүрийн өмнө: 100k, 24 цаг + reconnect шуурга + broker унагах.
- Үр дүнг Grafana-д хадгалж, хандлагыг харна. Тасралтгүй profiling (async-profiler/Pyroscope) staging-д.
