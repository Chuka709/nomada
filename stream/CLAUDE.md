# stream/ — stream processor (Java 21 + Kafka Streams)

Модуль: M01 (мониторинг, түүх). Шат 0 прототип. Архитектур: `docs/02` (4–5-р алхам), найдвартай байдал: `docs/12`,
хурд: `docs/15`.

## Урсгал

```
telemetry.decoded ──► Kafka Streams (exactly-once v2) ──► telemetry.clean ──┬─► ClickHouse positions (багц)
   (gateway)          1. dedupe (window store)                              ├─► Valkey сүүлийн төлөв
                                                                            └─► Centrifugo units:<tenant>
                                                                                + groups:<tenant>:<group>
   unit.groups (outbox relay) ──► санах ойн map (машин → бүлэг + өвөг) ─────────────┘
                      2. байршлын чанар (KV store)

raw.packets   (gateway) ──► ClickHouse raw_packets        (30 хоног; M08 түүхий мессеж харагч)
raw.undecoded (gateway) ──► ClickHouse undecoded_packets  (30 хоног; M08 танигдаагүй төхөөрөмж, docs/12)
```

Нэг процесст дөрвөн хэсэг (`Main`). Sink бүр **өөрийн consumer group**-тэй: ClickHouse унавал газрын зураг
(Valkey) зогсохгүй (`docs/12` «Эвдрэлийн үеийн зан төлөв»), Kafka-д хуримтлагдаад сэргэхэд гүйцээнэ.

| Хэсэг | Баталгаа | Idempotent учир |
|---|---|---|
| Dedupe + чанар → `telemetry.clean` | exactly-once (transaction, changelog-той store) | — |
| ClickHouse sink (`BatchingConsumer` + `ClickHouseSink`) | at-least-once: insert амжилттай бол л commit | `ReplacingMergeTree`, түлхүүр `(tenant, unit, device_time, dedupe_hash)` |
| ClickHouse raw / undecoded sink (`ClickHouseSink` + `RawPacketRows`) | at-least-once, тусдаа group (`-clickhouse-raw`, `-clickhouse-undecoded`) | `ReplacingMergeTree`, ORDER BY-ийн төгсгөлд `packet_id` |
| Valkey sink (`ValkeySink`) | at-least-once | Lua: `device_time` хадгалснаас шинэ бол л бичнэ |
| Centrifugo sink (`CentrifugoSink`) | at-least-once, `--realtime-max-age`-ээс хуучныг алгасна | Клиент unit бүрийн `device_time`-аар хуучныг үл тооно |

Sink-ийн consumer нь `read_committed` (EOS-ийн transaction), eager `RangeAssignor` (rebalance-д буферээ хаяж,
commit хийсэн offset-оос дахин уншина). Алдаа гарвал partition-ыг pause хийж poll-ийг үргэлжлүүлнэ
(группээс хасагдахгүй), экспоненциал backoff ≤ 30 сек. Sink thread эсвэл Kafka Streams сэргэхгүйгээр
зогсвол (`ERROR`) процесс бүхэлдээ гарах код 2-оор зогсоно — orchestrator дахин эхлүүлж, commit хийсэн
offset-оос үргэлжилнэ (чимээгүй зогссон sink-ээс сэргийлнэ). Valkey эхлэхэд унтарсан байсан ч процесс асна
(Lua script-ийг эхний багцад ачаална).

Kafka Streams зарим дотоод алдаанд `ERROR` төлөвт ордоггүй: broker дахин асахад state updater thread
NullPointerException-оор унаж, процесс «RUNNING» харагдсаар юу ч боловсруулаагүй (`make dev-chaos kafka`,
2026-12-16). Үүнээс `health/StallWatchdog` хамгаална: 30 сек тутам Admin-аар group-ийн committed ба end
offset-ыг уншиж, lag-тай partition `--stall-timeout` (5 мин) урагшлахгүй бол мөн гарах код 2-оор зогсоно.
Kafka хүрэхгүй хугацааг тоолохгүй — broker буцаж ирмэгц stream өөрөө сэргэх боломжтой.

## Dedupe (`dedupe/`)
- Түлхүүр (`docs/12`): `unit_id | device_time | hash`. Hash = `packet_id`, `record_index`, `server_time`,
  `trace_id`, `device_time_status`, `quality`-гүй бичлэгийн deterministic protobuf-ийн SHA-256-ийн эхний 8 байт
  (`DedupeKey.contentHash`) — ClickHouse-ийн `dedupe_hash`-тай ижил (ADR-0010). **Алгоритмыг өөрчилбөл шинэ ADR.**
- Цонх `--dedupe-window` (анхдагч 6 цаг, Kafka-д бичигдсэн цагаар, хоёр тийш). Үүнээс хожуу ирсэн хуулбарыг
  ClickHouse нэгтгэнэ; Valkey-д нөлөөгүй.
- Protobuf задрахгүй мессежийг алгасна (`задрахгүй=` тоолуур) — partition зогсохгүй; түүхий нь `raw.packets`-д.

## Байршлын чанар (`quality/QualityFilter`)
`TelemetryRecord.quality` (schemas): `OK`, `NO_POSITION`, `NO_FIX`, `OUT_OF_RANGE` (хүрээ, NaN, 0/0), `SPEED`
(мэдээлсэн > 400 км/ц), `JUMP` (сүүлд хүлээн авсан цэгээс > 500 м, `--max-speed-kmh` 300-аас хурдан).
H02, GPS103 checksum-гүй тул эвдэрсэн пакет «хүчинтэй» координат гаргаж болно — энд барина.
- OK биш цэгийг **хадгална** (ClickHouse `quality`), гүйлт/аялал/сүүлийн байршилд тооцохгүй.
- Эхний цэг өөрөө буруу байсан бол: шинэ байрлалд бие биетэйгээ нийцсэн 2 цэг дараалан ирэхэд хүлээн авна.
- Лавлах цэг 1 цагаас хуучин бол шалгахгүй (зөөвөрлөсөн машин). Хоцорсон (хар хайрцгийн) цэгийг шалгана,
  лавлахыг өөрчлөхгүй.
- Тооцооны цаг: `device_time`; `FUTURE`/`TOO_OLD` бол `server_time` (дүрэм №4, `Records.effectiveTime`).

## DLQ (`stream.dlq`, docs/12)
- Алгассан мессеж алдагдахгүй: value = эх байт (өөрчлөлтгүй), key = эх түлхүүр. Header: `dlq.stage`
  (`dedupe`/`clickhouse`/`command_status`/`alerts`/`routes`), `dlq.reason` (`protobuf`/`invalid_id`/`invalid`/`rejected`), `dlq.detail` (≤ 500),
  `dlq.source.topic`/`.partition`/`.offset`, `dlq.at_ms` (`stream/.../dlq/Dlq.java`). Retention 30 хоног.
- **dedupe:** `telemetry.decoded`-ийн задрахгүй мессеж → topology-ийн салаагаар `stream.dlq` (EOS-ийн нэг
  transaction-д). Partition зогсохгүй.
- **clickhouse:** задрахгүй, UUID буруу, ClickHouse татгалзсан (400) мөр → `KafkaDlqWriter` (idempotent,
  `acks=all`, 30 сек timeout). Offset-ийг **DLQ баталгаажсаны дараа** commit; DLQ бичигдэхгүй бол бүх багцыг
  дахин (ReplacingMergeTree давхардлыг нэгтгэнэ).
- Valkey/Centrifugo нь ижил `telemetry.clean`-ийг уншдаг тул задрахгүй мөрийг зөвхөн алгасна (ClickHouse-ийн
  DLQ-д нэг удаа орно).
- Тоо: stats-ийн `dlq=` (бүх шат). Өсөлтөд анхааруулга — мониторингийн ажлын хамт (Шат 1).
- Дахин боловсруулах: код/схем зассаны дараа `make dev-dlq-replay ARGS="--stage dedupe"` (prod: `stream
  dlq-replay`). Анхдагч **dry-run** (тоолно); `--execute` үед эх key/value-г `dlq.source.topic` руу `acks=all`-аар
  бичнэ. Шүүлтүүр: `--stage`, `--reason`, `--since`/`--until` (`dlq.at_ms`, ISO-8601 UTC), `--limit` (10000).
  Зөвхөн `telemetry.decoded`/`telemetry.clean` руу бичнэ (header-ээс ирсэн бусад topic-ийг үл тоомсорлоно).
  `dlq.*` header хасагдаж, `replayed_from=stream.dlq/<p>/<offset>` нэмэгдэнэ. DLQ-ээс устгахгүй — давтан
  ажиллуулбал давтан бичнэ (dedupe цонх 1 цаг, цаашаа ReplacingMergeTree нэгтгэнэ).

## Гаралт
- **ClickHouse** `positions` (`db/clickhouse/migrations`): HTTP JSONEachRow, `--ch-batch` 10000 мөр эсвэл
  `--ch-linger` 1 сек (`docs/15`), timeout 30 сек. `device_time` = тооцооны цаг; итгэлгүй төхөөрөмжийн цагийг
  `params_int["device_time_raw_ms"]`-д. UUID буруу мөрийг алгасна (`алгассан=`). ClickHouse өгөгдлийг
  татгалзвал (HTTP 400) багцыг хоёр хувааж хортой мөрийг тусгаарлан алгасна (лог: unit, packet, index;
  түүхий нь `raw.packets`-д) — partition түгжигдэхгүй. 5xx, 404 (хүснэгт алга), timeout — бүх багцыг дахин.
- **ClickHouse** `raw_packets`, `undecoded_packets` (M08): мөрийн хэлбэр нь `RowFormat` (`RawPacketRows`).
  Төхөөрөмжийн байт `payload_hex` (том үсэг) — JSONEachRow-д binary найдвартай биш. Танигдаагүй төхөөрөмжийн
  tenant/unit = тэг UUID. `reason` = `UndecodedReason` угтваргүй жижиг үсгээр (`unknown_device`). 64 KB-аас том
  пакет, `received_at`-гүй мөр → DLQ (`invalid`). TTL 30 хоног (өдрийн partition) — 30 хоногоос хуучин
  `received_at`-тай мөрийг ClickHouse бичихгүй. Тоолуур: `stream_clickhouse_raw_*`, `stream_clickhouse_undecoded_*`.
- **Valkey**: `unit_state:{tenant}:<unit>` hash — `pos` (JSON: lat, lon, speed_kmh, course_deg, …, device_time),
  `device_ms`, `seen_ms` (хамгийн сүүлийн server_time, ямар ч бичлэг); `unit_params:{tenant}:<unit>` hash —
  тоон параметр бүрийн сүүлийн утга (мэдрэгч, ADR-0025 §3): талбар `1<нэр>` (асаалттай, тодорхойгүй), `0<нэр>` (унтраалттай),
  утга `<мс>:<тоо>`, ≤ 1000 талбар; `tenant_units:{tenant}` set. `{tenant}`
  hash tag — cluster-д tenant-ийн түлхүүрүүд нэг slot-д. Timeout: холболт 2 сек, socket 5 сек.
- **Centrifugo** (`CentrifugoSink`): tenant бүрийн `units:<tenant_id>` суваг, мессеж `{"positions":[{unit_id, lat, lon, …}]}`
  (Valkey-ийн `pos`-той ижил талбар + `unit_id`). Зөвхөн чанар OK; багц (`--live-batch`/`--live-linger`) дотор unit
  бүрийн хамгийн шинэ цэг; tenant-ийн ≤ 500 unit нэг мессежид; бүх tenant нэг HTTP `/api/batch` дуудлагаар
  (timeout 5 сек, түлхүүр орчны `CENTRIFUGO_API_KEY`). `server_time` нь `--realtime-max-age` (30 сек)-ээс
  хуучин цэгийг тархаахгүй: Centrifugo унаад сэргэхэд хуримтлалыг дахин цацахгүй — клиент эхний төлөвийг
  Valkey-ээс авна (docs/12: Centrifugo унавал вэб polling). HTTP алдаа → бүх багцыг дахин; нэг командын алдаа
  (namespace, суваг) → лог + `алдаа=` тоолуур, дахин оролдохгүй. tenant_id UUID биш бол алгасна (сувгийн нэр).
  Клиент сувагт зөвхөн JWT-д заасан бол нэвтэрнэ (namespace-д `allow_*` хаалттай, docs/05) — токен олгох нь
  API-ийн ажил. **Суваг tenant-ийн бүх unit-ийг агуулна:** `units:<tenant>`-ийн токенийг зөвхөн бүх unit-ийг
  харах эрхтэй хэрэглэгчид олгоно; unit ACL-ээр хязгаарлагдсан хэрэглэгчид бүлгийн суваг хэрэгтэй (docs/02,
  дараагийн ажил) — эс бөгөөс ACL-ийг тойрно. `--centrifugo-url=` (хоосон) — унтраана. Local тохиргоо: `infra/local/centrifugo/config.json`
  (`units` namespace, history 100 / 5 мин — дахин холбогдоход нөхөх, e2e шалгалт).

## Ажиллуулах
```bash
make dev-up-telemetry && make dev-seed     # Kafka topic (telemetry.clean орно), ClickHouse migration
make dev-gateway REGISTER=200              # өөр терминалд
make dev-stream                            # ARGS="--threads=4 --guarantee=at_least_once"
make dev-sim N=200
./scripts/dev/stream-e2e.sh 500 --protocol=h02 --duration=20s   # бүгдийг нэг командаар (Centrifugo-г ч шалгана)
```
Сонголт: `stream/build/install/stream/bin/stream --help`. ClickHouse-ийн нууц үг: орчны `CH_PASSWORD`
(аргументаар биш). Kafka клиентийн лог WARN+ (`build.gradle.kts`); `STREAM_OPTS=-Dorg.slf4j.simpleLogger.log.org.apache.kafka.streams=info`.

## Бүлгийн суваг (`groups/`, ADR-0011)
- `UnitGroupsLoader` `unit.groups`-ийг (compacted) consumer group-гүй, эхнээс нь уншиж `UnitGroups`-д хийнэ,
  дараа нь шинэчлэлийг дагана. Centrifugo sink байршлыг tenant-ийн сувагт ба машины бүлэг бүрийн (өвөг бүлгүүдийг
  оруулаад) `groups:<tenant>:<group>` сувагт нийтэлнэ — багц бүрт суваг бүрд нэг publish.
- **Fail-closed:** topic-ийг төгсгөл хүртэл уншаагүй (эхлэх, topic алга, Kafka унасан) үед бүлгийн суваг руу юу ч
  илгээхгүй (`бүлэг_бэлэн_биш` тоолуур); tenant-ийн суваг хэвээр. Бичлэгийн tenant байршлынхтай зөрвөл, эсвэл
  бичлэг хүчингүй бол бүлэг өгөхгүй (хуучин гишүүнчлэлээр publish хийхгүй).
- Хоцрол: гишүүнчлэлийн өөрчлөлт → outbox → relay → энд хэдхэн секунд; энэ хооронд хасагдсан машин бүлэгт очиж болно.

## Outbox relay (`relay/`, `stream relay`)
PostgreSQL `outbox` → Kafka (`device.registry`, `unit.groups`, `unit.sensors`, `integration.events`; docs/02, ADR-0011). Stream-ээс
тусдаа процесс, нэг image: `make dev-relay` (`stream relay --help`).
- Нэг transaction-д: нийтлээгүйг `id`-ийн дарааллаар `FOR UPDATE` (SKIP LOCKED **биш**) → Kafka (idempotent,
  `acks=all`) бүгд баталтал хүлээнэ → `published_at` → commit. At-least-once: commit унавал дахин илгээнэ —
  compacted topic-д хор хөнөөлгүй. `payload IS NULL` → tombstone. `headers` (jsonb) → Kafka header.
- Нэг түлхүүрийн мөрүүд commit-ийн дарааллаар id авдаг (бичигч машиныг түгждэг — `app.emit_unit_groups`), relay
  дарааллаар уншина, producer нэг partition-д дарааллыг хадгална. **Нэг replica**: хоёр дахь нь түгжээнд хүлээнэ.
- Login: `gps_relay`-ийн гишүүн (local: `gps_outbox_relay`, `db-migrate.sh pg up` үүсгэнэ; нууц үг
  `RELAY_PG_PASSWORD`). Эрх нь зөвхөн `outbox` (бүх tenant, `relay_all` policy). PgBouncer биш, шууд PostgreSQL.
- Алдаа: rollback (мөр нийтлээгүй хэвээр) → backoff ≤ 30 сек; холболтын алдаанд дахин холбогдоно. Хоцрол
  (`хүлээгдэж буй`, `хамгийн хуучин`) `--stats-interval` тутам логт.

## Командын үр дүн (`sink/CommandStatusSink`, ADR-0015)
`device.command.results` (gateway бичнэ) → PostgreSQL `app.apply_command_result()` → `device_commands`-ийн төлөв.
- Login: `gps_command_status`-ийн гишүүн (local: `gps_command_status_sink`, `db-migrate.sh pg up` үүсгэнэ; нууц үг
  `COMMAND_STATUS_PG_PASSWORD`). Хүснэгтэд шууд эрхгүй — функц (эзэн `gps_command_writer`, SECURITY DEFINER)
  шилжилтийг шалгана: зөвхөн урагш, давталт өөрчлөхгүй → багцыг дахин оролдох нь аюулгүй.
- Багц = нэг transaction, мөр бүр savepoint: сангийн утгын алдаа (22xxx/23xxx) → `stream.dlq`
  (`command_status`), холболт/timeout → бүх багцыг дахин. `--command-status-pg-url=` (хоосон) бол унтарна.

## Анхааруулга (`alerts/`, `stream alerts`, ADR-0019)
Тусдаа процесс (`make dev-alerts`), нэг image: байршлын урсгалыг удаашруулахгүй. Consumer group `nomada-alerts`.
```
telemetry.clean ─► Evaluator (unit бүрийн төлөв: KV store) ─► alert.events ─► AlertSink ─► PostgreSQL app.apply_alert_event()
alert.rules, geofences, unit.sensors (outbox relay, compacted) ─► RuleBook (санах ой) ┘                 └─► Centrifugo alerts:<tenant>:<user>
```
- `Evaluator` цэвэр функц, цагийг зөвхөн `device_time`-аас авна. API-ийн түүхээр туршилттай (`/v1/alert-rules/preview`)
  **ижил дүн** гаргах ёстой: хоёулаа нэг туршилтын хэрэгслээр шалгагдана (`EvaluatorTest`). Нэгийг нь өөрчилбөл нөгөөг нь хамт.
- Нэг нөхцөл биелсэн хугацаа = нэг мөр. `alertId` нь (дүрэм, машин, эхэлсэн цаг)-аас тогтмол гардаг → дахин боловсруулалт
  давхар мөр үүсгэхгүй. Дүрмийн логик өөрчлөгдвөл (`logicHash`) тухайн дүрмийн төлөв шинээр эхэлнэ.
- Дүрэм, геозон эхнээсээ дуустал уншигдаагүй бол шалгаж эхлэхгүй. Заасан геозон алга бол тэр дүрэм ажиллахгүй (`ready`).
- **SOS, тэжээл** (`Signals`): байршилгүй бичлэгээс ч, сүүлийн байршилтай ижил секундтэй бичлэгээс ч гарна. Хожуу ирсэн
  хуучин SOS өөрийн цагаараа тусдаа бүртгэгдэнэ (`Evaluator.urgent`). Дохионы нэрс API-ийн `evaluate.ts`-тэй ижил.
- **Холболт тасрах** нь цагийг `server_time`-аас (`lastSeen`) хэмжинэ: 30 сек тутам бүх төлөвийг гүйж шалгана. Дүгнэхгүй үе:
  бид өөрсдөө хоцорсон (`ConsumerLag`), асаад эхний тойрог, олон машин зэрэг чимээгүй (`OutageGuard`, ≤ 6 цаг). Сүүлийнх нь
  манай талын гэмтлийн шинж: `stream_alerts_offline_held` > 0 ба ERROR лог. `OutageGuard` нэг процесс дотор л нийлүүлдэг:
  олон instance ажиллуулбал тус бүр өөрийн хэсгээр шийднэ.
  Түүхээр турших нь `device_time`-ийн завсраар тооцдог тул нөхөж илгээсэн үед дүн нь зөрнө.
- 2 минутаас илүү хоцорсон мэдээлэл → анхааруулга төвд орно, цонх гарахгүй (`late`).
- Цонх: хүлээн авагчийг илгээх мөчид `app.alert_recipients()`-ээр (машины ACL, эрх) асууна — хуучирсан эрхээр илгээхгүй.
  Цонх алдагдаж болно; вэб үе үе асууж нөхнө. Мөр бичигдсэний дараа л илгээнэ.
- Мэдрэгчийн нөхцөл (`sensor`): мэдрэгчийг машин бүрд нэрээр нь (том, жижиг үсэг ялгахгүй) `unit.sensors`-оос олж, `Sensor`
  утгыг тооцно (API-ийн `readSensor`-той ижил, `schemas/sensors/cases.json`). Параметр ирээгүй бичлэгт өмнөх утга ≤ 2 цаг;
  бичлэгийн завсар > 2 цаг бол тохиолдол завсрын өмнө хаагдана. Мэдрэгчгүй, хүрээнээс гадуур, асаалт унтраалттай
  (`only_ignition_on`) бол нөхцөл биелэхгүй. Хязгаар давсан утгын хамгийн их хазайсныг `RuleState.worst`-д хадгалж,
  `AlertEvent.sensors`-оор эхлэх, дуусах мессежид илгээнэ.
- Шинэ нөхцөлийн төрлийг танихгүй хуучин процесс тэр дүрмийг алгасна: topic → stream → migration → API → вэб дарааллаар гаргана.
- Login: `gps_alert_sink`-ийн гишүүн (local: `gps_alerts`, `db-migrate.sh pg up` үүсгэнэ; нууц үг
  `ALERT_SINK_PG_PASSWORD`). Хүснэгтэд шууд эрхгүй, зөвхөн функц.
- Метрик `:9402`: `stream_alerts_*_total`, `stream_alerts_evaluate_latency_seconds`, `stream_alerts_popup_latency_seconds`
  (хоёулаа `server_time`-аас; зорилт p99 < 5 сек).
- Ачааллын хэмжилт (CI-д ажиллахгүй): `./gradlew test -Dalerts.load=true --tests "*AlertsKafka*"` →
  `build/alerts-load.txt`. Өөр тесттэй зэрэг бүү ажиллуул.
  2026-12-22 (local WSL2, 20 000 машин × 10 дүрэм, 400 геозон, 2000 бичлэг/сек, 60 сек, секундэд ~120 анхааруулга; Kafka-гийн
  өгөгдөл санах ойд): хоцрогдол 0, `server_time` → цонхны хүсэлт p50 0.32, p95 0.47, p99 0.74, max 1.2 сек.
  «Холболт тасрах» дүрэмтэй (30 сек тутмын шалгалттай): p50 0.33, p95 0.47, p99 1.27, max 1.6 сек.

## Маршрут (`routes/`, `stream routes`, ADR-0021 §4)
Тусдаа процесс (`make dev-routes`), consumer group `nomada-routes`.
```
telemetry.clean ─► StopTracker (unit бүрийн төлөв: KV store) ─► route.events ─► RouteSink ─► PostgreSQL app.apply_route_event()
route.stops (outbox relay, compacted) ─► RouteBook (санах ой) ┘
```
- Ирсэн = радиус дотор 2 минут (цаг нь **орсон** мөч); явсан = ирмэгээс 50 м гарсан. Цаг зөвхөн `device_time`-аас.
- Хожуу ирсэн бичлэг тусдаа урсгалаар шалгагдана: шинэ байршлын төлөвийг эвдэхгүй, өнгөрсөн ирсэн цагийг нөхнө.
- Зогсохдоо унтдаг төхөөрөмж (5 туршилтын машины 3 нь): радиус дотор дуугүй болоод тэндээсээ сэрвэл тэнд байсанд тооцно.
- «Хүргэсэн»-ийг систем тавихгүй. Гараар тэмдэглэсэн цагийг функц дарж бичихгүй (`stale`).
- Дүрэмтэй адил `RouteBook` эхнээсээ дуустал уншигдаагүй бол шалгаж эхлэхгүй (`CompactedLoader`, анхааруулгатай дундын).
- Login: `gps_route_sink`-ийн гишүүн (local: `gps_routes`; нууц үг `ROUTE_SINK_PG_PASSWORD`). Зөвхөн функц.
- Метрик `:9405`. Ирэх цагийг энд биш, API-ийн `dispatch` процесс тооцно (`api/src/dispatch/`).

## Хэмжилт (local WSL2, 1 Kafka broker, 2026-12-14)
`stream-e2e.sh`, 500 төхөөрөмж × 1 сек:
- Алдагдал 0: teltonika 29911/29911, h02 9895/9895, gps103 9910/9910 (ижил секундын 5 бичлэг ADR-0010-оор хадгалагдсан).
- `server_time → Valkey` тогтвортой үед p50 ~120 мс, p99 200–700 мс (EOS, commit 100 мс); `at_least_once`-д
  p50 ~40 мс, p99 70–250 мс. Эхний 20–30 сек болон үе үе p99 3–15 сек: local broker transaction-ыг
  удаан бичдэг (`CONCURRENT_TRANSACTIONS` WARN) ба тэр үед gateway-ийн ACK p99 ч 2.5 сек болдог — бодит
  кластер (RF=3, NVMe)-т 100k ачааллын тестээр хэмжинэ (`docs/phases/phase-0.md` гарц шалгуур).

## Дүрэм
- Гадагш дуудлага бүр timeout-той (ClickHouse HTTP, Valkey, Centrifugo HTTP). Нууц үг кодонд, аргументад биш.
- Sink idempotent байх ёстой (at-least-once). Шинэ sink нэмэхэд тусдаа consumer group.
- `quality`, `dedupe_hash`-ийн утгыг өөрчлөх нь гэрээ — schemas, ADR.
- Тест: `./gradlew check` (TopologyTestDriver; ClickHouse, Valkey — Testcontainers, Docker байхгүй бол алгасна).
- Анхааруулга, геозон, зогсолт, цэгийн чанар өөрчилбөл `./gradlew mutation` (docs/14). Геозоны зайн жишээ `schemas/alert-rules/zones.json`-ийг
  API-тай хуваалцана.

## Метрик (Prometheus)
- `GET :9401/metrics` (`--metrics-port`, `--metrics-host`; local-д 127.0.0.1). Хоцрогдол бүгд gateway хүлээн
  авснаас (`server_time`) тоологдох тул SLO bucket нь docs/15-ын **хуримтлагдсан** төсөв:
  `stream_process_latency_seconds` `le="0.45"` (gateway 150 + stream 300), `stream_publish_latency_seconds{sink=valkey|centrifugo}`
  `le="0.55"` (+ publish 100), хоёулаа `le="2.0"` (төгсгөл хүртэл). `stream_clickhouse_insert_latency_seconds` — багц.
- `stream_consumer_lag_records{group=…}` — `health/ConsumerLag`: Streams-ийн болон sink бүрийн group-ийн нийт lag
  (Admin, 30 сек тутам; уншиж чадаагүй бол NaN). telemetry.clean transactional тул гүйцсэн ч partition бүрт ~1.
- Kafka-гийн `kafka_*` (KafkaStreamsMetrics): partition/task/processor-node бүрийн series-ийг `MetricsServer`
  хасна (олон мянга болно). Тиймээс Kafka-гийн `records-lag-max` харагдахгүй — lag-ийг дээрх gauge-аас.
- Тоолуур: `stream_*_total` (forwarded, duplicates, dlq, clickhouse_rows, valkey_updated, centrifugo_* г.м.),
  `stream_position_quality_total{quality}`. Логийн `Stats.line()` хэвээр.
