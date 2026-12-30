# gateway — төхөөрөмжийн gateway (M08, Шат 0)

Java 21 + Netty. Төхөөрөмжийн TCP холболтыг хүлээн авч, Traccar-ийн decoder-оор задлаад Kafka руу (`acks=all`) бичнэ; **зөвхөн Kafka баталгаажуулсны дараа** төхөөрөмжид ACK буцаана (дүрэм №2, ADR-0003). Протокол (TCP): **Teltonika** (codec 8/8E/16/12/13, порт 5027), **GT06** (5023), **Wialon IPS** 1.1/2.0 (5039), **H02** (5013), **GPS103**/TK103B (5001), **Ruptela** (5046), **Meitrack** (5020, бүх загвар: AAA текст, CCC/CCE хоёртын), **Fifotrack** (5124). Порт бүрийг `--<протокол>-port=0`-ээр унтраана.

## Командууд
```bash
make dev-up-telemetry && make dev-seed      # Kafka + topic (repo-ийн үндсээс)
make dev-gateway REGISTER=200               # build + симуляторын 200 IMEI-г бүртгээд ажиллуулна
make dev-sim N=200                          # симулятор → gateway (5027)
./scripts/dev/gateway-e2e.sh 1000 --duration=30s   # симулятор → gateway → Kafka, алдагдал/Kafka-гийн тоог шалгана
./gradlew check                             # compile (Error Prone + NullAway, -Werror) + Spotless + тест (Docker байвал Kafka-тай)
./gradlew spotlessApply                     # формат
./gradlew mutation                          # ACK логикийн mutation тест (docs/14), дараа нь ../scripts/ci/mutation-score.py
build/install/gateway/bin/gateway run --help
build/install/gateway/bin/gateway register --count=1000 [--imei-base=…] [--tenant=<uuid> --unit-ids=<файл>] [--inactive|--delete]   # зөвхөн local dev
```
SIGTERM (ADR-0039): `/ready` 503 → `--drain-delay` → шинэ холболт хүлээхгүй → холболтуудыг секундэд `--drain-rate`-ээр чөлөөлнө (командын хариуг ≤ 10 сек хүлээж, ACK-ийг явуулаад хаана) → үлдсэн ACK-ийг `--shutdown-timeout` хүртэл дуусгана.
Ачаалалтай үед солих шалгалт: `./scripts/dev/gateway-roll.sh 1000`. Production-д солих: `infra/runbooks/gateway-rolling.md`.

## Fuzz (Jazzer, docs/14)
`DecoderFuzzTest` протокол бүрийн decoder-ийг fuzz хийнэ. Fuzz-ийн байтыг `DecoderFuzz` протоколын **зөв фрейм** (урт, CRC/checksum, бүртгэлтэй IMEI, бодит codec/команд) болгодог — эс бөгөөс санамсаргүй байт CRC-ийн шалгалтад л зогсоод Traccar-т хүрэхгүй. Дунд нь эвдэрсэн байт, Kafka-гийн баталгаа ба алдааг холино. Алдаа гэж тооцох зүйл: pipeline-ийн төгсгөлд exception хүрэх; Kafka-д protobuf-аар задрахгүй, хүрээнээс гадуур координаттай, unit/tenant-гүй, шалтгаангүй undecoded бичлэг; бүх баталгаа ирсний дараа `autoRead=false`-оор гацсан холболт; чөлөөлөгдөөгүй оролтын `ByteBuf`.
```bash
./gradlew test --tests '*DecoderFuzzTest*'          # PR бүрд: smoke (протокол бүрт 200 seed) + олдсон алдааны оролтыг давтах
JAZZER_FUZZ=1 JAZZER_INSTRUMENTATION_INCLUDES='org.traccar.**:mn.nomada.**' \
  ./gradlew test --rerun --tests '*DecoderFuzzTest.teltonika'   # жинхэнэ fuzz (нэг удаад нэг протокол, 10 мин)
```
Шөнө бүр: `.github/workflows/gateway-fuzz.yml` (8 протокол зэрэг, corpus кэштэй). Олдсон оролтыг (`crash-*`) `src/test/resources/mn/nomada/gateway/pipeline/DecoderFuzzTestInputs/<протокол>/`-д commit хийвэл regression тест болно. Traccar decoder-ийн exception нь алдаа **биш** — `FrameGate` түүнийг `PARSE_ERROR` болгож хадгална (ADR-0009).

## Бүтэц
| Зам | Юу |
|---|---|
| `traccar/src/upstream/java` | Traccar-ийн файлууд **өөрчлөлтгүй** (`traccar/upstream.txt`-ийн commit, лицензийн толгойтой). **Гараар бүү засварла** — `traccar/sync.sh` дарж бичнэ, CI шалгана. |
| `traccar/src/shim/java` | Traccar серверийн ангиудын (Config, ConnectionManager, DeviceSession, CacheManager, …) ижил нэртэй, хамгийн бага орлуулагч — decoder өөрчлөлтгүй compile болно. Энд манай код. |
| `traccar/` модуль | Error Prone/NullAway/-Werror-гүй (upstream код). `LICENSE.txt`, `NOTICE` jar-ын META-INF-д. |
| `src/main/java/mn/nomada/gateway` | Манай код (Error Prone + NullAway `-Werror`). ArchUnit (`ArchitectureTest`): `protocol` нь Kafka/сан/HTTP/бусад давхаргыг дуудахгүй; `pipeline`, `protocol`-д `Thread.sleep`, `Future.get`, `join` болон JDBC/HTTP client хориотой; багцын цикл хориотой. |
| `pipeline/FrameGate` | **Гол handler.** Decoder-ийн бичсэн ACK-ийг барьж, фреймийн Kafka бичлэг бүгд баталгаажсаны дараа фреймийн дарааллаар явуулна; хүлээх үед `autoRead=false`. Kafka алдаа → ACK-гүй хаана (төхөөрөмж дахин илгээнэ). |
| `pipeline/Messages` | Traccar `Position` → `TelemetryRecord` (хурд knot → км/ц, бүх атрибут `params`-д, cell tower/Wi-Fi нь `params["network"]` JSON), `RawPacket`, `UndecodedPacket`. |
| `protocol/*Spec` | Протокол бүрийн тохиргоо: frame decoder, Traccar decoder, CRC шалгалт (Traccar Teltonika-гийн CRC-г шалгадаггүй), keepalive. |
| `registry/` | `device.registry` (compacted)-ийг эхнээс уншиж санах ойд; порт нээхээс өмнө дуусна. Эх сурвалж нь PostgreSQL-ийн `devices`/`units` trigger → outbox → relay (migration `20261216000100`); `version` нь Unix микросекунд — `gateway register` (dev) ч мөн адил. |
| Protobuf | `../schemas/proto`-оос build бүрд (`build/generated`, commit хийхгүй). protoc = `protobuf` хувилбар (`buf.gen.yaml`-тэй хамт шинэчил). |

## Фрейм бүрийн шийдвэр (`FrameGate.plan`)
| Нөхцөл | Kafka | Төхөөрөмжид |
|---|---|---|
| Бүртгэлтэй, идэвхтэй, өгөгдөлтэй | `raw.packets` + бичлэг бүр `telemetry.decoded` (түлхүүр unit_id); координат хүрээнээс гадуур бол тэр бичлэгийн оронд `raw.undecoded` (INVALID_VALUE) | Бүгд баталгаажсаны дараа decoder-ийн ACK |
| Нэвтрэлт (бүртгэлтэй) / keepalive `0xFF` | — | Шууд (дарааллаараа) |
| Бүртгэлгүй / идэвхгүй IMEI | `raw.undecoded` (UNKNOWN/INACTIVE_DEVICE, түлхүүр IMEI) | Traccar-ийн татгалзал (`0`), дараа нь хаана |
| Холболтын дунд идэвхгүй болсон, нэвтрэлтгүй өгөгдөл | `raw.undecoded` | ACK-гүй хаана |
| CRC буруу | `raw.undecoded` (CRC_MISMATCH) | ACK-гүй хаана |
| CRC зөв, Traccar decode алдаа (ADR-0009) | `raw.undecoded` (PARSE_ERROR, «… (ACK)») | бүртгэлтэй идэвхтэй төхөөрөмжид `ProtocolSpec.parseErrorAck` (Teltonika бичлэгийн тоо, GT06 протокол+serial, Wialon `#AD#-1`/`#AB#n`, Ruptela `0002640113bc`, Meitrack CCC `@@…,CCC,n*XX`, Fifotrack A03 `##…,A03,цаг*XX`; өгөгдөлд ACK-гүй H02/GPS103, Meitrack AAA/CCE, Fifotrack A00/A01 — хоосон, юу ч илгээхгүй), холболт үлдэнэ; бусад тохиолдолд ACK-гүй хаана |
| Traccar зарим/бүх бичлэгийг алгассан (`ProtocolSpec.expectedRecords`, одоогоор Wialon) | raw.packets + задарсан бичлэг + `raw.undecoded` (PARSE_ERROR, «k/n бичлэг задарсангүй») | Traccar-ийн хариу; хариу бичээгүй бол `unparsedReply` (Wialon `#AD#-1`) |
| Нэвтэрсэн холболт дээр бүртгэлгүй өөр IMEI | `raw.undecoded` (шинэ IMEI-ээр); өмнөх сесс цэвэрлэгдэнэ | Traccar-ийн татгалзал, дараа нь хаана |
| Фреймийн хил эвдэрсэн (хэт урт, сөрөг урт) | `raw.undecoded` (PARSE_ERROR, хоосон payload — байтыг салгах боломжгүй) | ACK-гүй шууд хаана |

## Дахин задлах (`gateway reprocess`, ADR-0044)
- `raw.undecoded`-ийн PARSE_ERROR, INVALID_VALUE, UNSUPPORTED_FORMAT пакетыг энэ хувилбарын decoder-оор `FrameGate`-ээр дахин дамжуулна
  (`Redecoder`); эзэн, `packet_id`, `server_time` нь анхныхаараа. Анхдагч dry-run. Runbook: `infra/runbooks/undecoded-reprocess.md`.
- Шинэ протокол: `Protocols`-д нэмнэ. Фреймээс өөр холболтын төлөв (Wialon 2.0 шиг) хэрэгтэй бол `ProtocolSpec.restore`; `RedecoderTest`
  шууд ирсэнтэй нь тулгана.

## Протокол бүрийн онцлог
| Протокол | Фрейм | Бүрэн бүтэн байдал (манай, Traccar шалгадаггүй) | Төхөөрөмжид хариу |
|---|---|---|---|
| Teltonika | 2 байт урт (нэвтрэлт) / `00000000` + 4 байт урт + … + CRC | CRC-16/IBM өгөгдлийн хэсэгт | Нэвтрэлт `01`/`00`; өгөгдөл: бичлэгийн тоо (4 байт) |
| GT06 | `7878` (1 байт урт) / `7979` (2 байт), `0D0A`-аар төгсөнө | CRC-ITU (X-25) фреймийн бодит хилээр (уртын талбарыг буруу тоолдог төхөөрөмжийг Traccar шиг зөвшөөрнө). Нэвтрэлтийг (0x01) шалгахгүй — Traccar-ийн бодит жишээнд CRC-гүй богино нэвтрэлт бий, IMEI-г registry шалгана | Нэвтрэлт, heartbeat (0x13), байршил (0x12) г.м. — Traccar-ийн бичдэг бүхэн, Kafka-гийн дараа |
| H02 | `*…#` текст / 32, 45 байт `$…` хоёртын (`H02FrameDecoder`) | Checksum байхгүй — зөвхөн бүтэц (`*…#`, хоёртын урт). Тусдаа нэвтрэлтгүй (`isLogin` = false). Traccar төхөөрөмжийг хайхаас өмнө задалж чадаагүй (GPS fix-гүй) фреймийг `identifier`-ээр бүртгэлтэй төхөөрөмжид хамааруулж raw.packets-д бичнэ, холболт үлдэнэ | V1-д `*HQ,id,V4,V1,…#`, heartbeat-д `*HQ,id,HTBT#` — Kafka-гийн дараа. Төхөөрөмж дахин илгээдэггүй |
| GPS103 (TK103B) | `;`, `\n`, `*` тусгаарлагч (`CharacterDelimiterFrameDecoder`, тусгаарлагчийг үлдээнэ) | Checksum байхгүй. Нэвтрэлт = Traccar-ийн дүрэм (`imei:`, ≤ 30 байт); `<imei>;` heartbeat, хоосон мөр — keepalive; `identifier` = `imei:(\d+)` (H02-тэй ижил) | Нэвтрэлт `LOAD` (бүртгэлгүй IMEI-д ч Traccar бичдэг — gateway дараа нь хаана), heartbeat `ON`. Байршилд хариугүй |
| Ruptela | урт u16 + payload + CRC (`LengthFieldBasedFrameDecoder`) | CRC-16/KERMIT payload-д, big-endian (Traccar-ийн бүх жишээ таарсан). Тусдаа нэвтрэлтгүй — пакет бүр IMEI-тэй | Бичлэг (1/68): `0002640113bc`; таних/heartbeat (15/16) г.м. — Traccar-ийнх. Heartbeat (16) keepalive — Kafka-д бичихгүй. `RuptelaProtocolEncoder`-ийн зөвхөн `encodeContent` shim-д |
| Meitrack | `$$<flag><урт>,IMEI,команд,…*XX\r\n` (`MeitrackFrameDecoder`, урт = эхний таслалаас `\r\n` хүртэл) | Checksum = `*`-ийг оролцуулсан байтын нийлбэр mod 256 (Traccar-ийн бодит жишээгээр баталсан; гараар зассан цөөн жишээ таардаггүй). Тусдаа нэвтрэлтгүй — фрейм бүр IMEI-тэй. CCE-д бичлэгийн тоог (`expectedRecords`) шалгана | CCC: `@@<flag><урт>,IMEI,CCC,<тоо>*XX` (Traccar-ийнх). AAA, CCE-д Traccar хариулдаггүй (upstream-ийг дагав; бодит T366G-ээр шалгана). Зураг (D00/D03) Шат 0-д идэвхгүй: raw.packets-д бичнэ, төхөөрөмжөөс зураг татахгүй |
| Fifotrack | `$$<урт>,IMEI,index,команд,…*XX` (`FifotrackFrameDecoder`, `\r\n`-ийг хасна) | Checksum = `*`-ээс өмнөх байтын XOR. Тусдаа нэвтрэлтгүй. Анхны фрейм задрахгүй ч `identifier`-ээр бүртгэлтэй бол A03-д ACK өгнө | A03: `##<урт>,IMEI,index,A03,цаг*XX` (Traccar checksum-ийг нийлбэрээр тооцдог — upstream). A00/A01-д хариугүй. Зураг (D05/D06) Шат 0-д идэвхгүй |
| Wialon IPS | Мөр (`\r\n`, `LineBasedFrameDecoder`) | 2.0 (нэвтрэлт `#L#2.0;…`-ээс холболт дээр тогтооно): `#D# #SD# #B#`-ийн CRC-16/ARC — эх байтаар (CP1251 г.м. UTF-8 биш параметр). `#L#`-ийн CRC-г шалгахгүй (Traccar-ийн жишээ таардаггүй). 1.1-д CRC алга | `#AL#1`, `#AD#1`, `#AB#n`, `#AP#`. Бүртгэлгүй төхөөрөмжид Traccar хариу өгдөггүй (холболтыг хаана) |

Meitrack CCC: Traccar хариуны уртын талбарыг `27 + n/10` гэж тооцдог тул n ≥ 20 үед бодит уртаас их (40 → 31, бодитоор 28). Upstream-ийнхээр үлдээв (симулятор хариуг `\r\n`-ээр уншина); бодит T366G 20+ бичлэгийн хар хайрцгийг хоослоход хүлээн авах эсэхийг шалгана.

Wialon 2.0: Traccar CRC-г `#B#`-д бичлэг гэж тоолж `#AB#`-д нэгээр илүү тоо буцаадаг тул `WialonSpec.decoderInput` CRC-г шалгасны дараа decoder-т CRC-гүй мөр өгнө (raw.packets-д эх мөр). Traccar Wialon-ий `name:1:value` параметрийг double болгодог.

ACK алдагдвал (холболт тасарсан) төхөөрөмж дахин илгээнэ → Kafka-д давхардал үүсч болно; dedupe нь stream-д (docs/12). Traccar зарим Teltonika загварыг зөвхөн төхөөрөмжийн тохиргоотой (`decoder.extended`, загвар) задалдаг — registry-д загвар/тохиргоо одоохондоо алга, ийм пакет PARSE_ERROR болно.

## Шинэ протокол нэмэх
1. `traccar/upstream.txt`-д decoder (ба frame decoder)-ийг нэмээд `traccar/sync.sh`; compile алдаанаас хамаарлыг нэмнэ, серверийн анги бол `src/shim`-д орлуулагч.
2. `protocol/<Нэр>Spec` (порт = docs/17-ийн хүснэгт, CRC шалгалт, keepalive, тусдаа нэвтрэлтгүй бол `isLogin` = false, ADR-0009-ийн `parseErrorAck`) → `Main`-д `--<нэр>-port` сонголт ба bind.
3. Тест: Traccar-ийн бодит пакет (`src/test/resources/<протокол>/traccar-vectors.txt`, симуляторынхтай ижил), `GateHarness` + `Gt06GateTest`/`WialonGateTest`-ийн загвараар: ACK Kafka-гийн дараа, CRC, бүртгэлгүй төхөөрөмж, бодит жишээний ангилал.
4. `scripts/dev/simulate.sh`-ийн `GATEWAY_PROTOCOLS`, `gateway-e2e.sh`-ийн портын хүснэгт ба `OTHER_PORTS`, CI-д нэмж `./scripts/dev/gateway-e2e.sh 1000 --protocol=<нэр>`-ээр шалгана.

## Метрик (Prometheus)
- `GET :9400/metrics` (`--metrics-port`, 0 бол унтраана; `--metrics-host`, local-д 127.0.0.1). JDK HttpServer —
  Netty-ийн event loop-оос тусдаа thread.
- `gateway_ack_latency_seconds` — фрейм уншсанаас acks=all-ийн дараа ACK бичих хүртэл (docs/15: 150 мс).
  `le="0.15"` bucket яг төсөв: `rate(..._bucket{le="0.15"}) / rate(..._count)` = төсөвт багтсан хувь.
- `gateway_*_total` (frames, records, acked, undecoded, kafka_failures, dropped_acks), `gateway_connections`,
  `gateway_inflight`, `gateway_eventloop_delay_seconds` (секунд тутам worker бүрт илгээсэн хоосон task-ийн
  хүлээлт — event loop блоклогдвол өснө; `pendingTasks()`-ийг ашиглахгүй: loop гацахад scrape ч гацна).
- `kafka_producer_*` — producer-ийн бүх метрик (request_latency, record_queue_time, batch_size, compression_rate,
  record_retry). JVM: `jvm_*` (GC pause, heap). Логийн `Stats.snapshot()` хэвээр.

## Хэмжилт (local, 16 цөм WSL2: симулятор + gateway + Kafka 1 брокер нэг машин дээр)
- 1000 төхөөрөмж × 1 сек: алдагдалгүй; Kafka-д нэмэгдсэн тоо = ACK авсан тоо. Gateway-ийн ACK (уншсанаас ACK бичих хүртэл) тогтвортой үед p50 ≈ 4–5 мс, p99 ≈ 8–13 мс.
- 10,000 төхөөрөмж × 1 сек (~10k фрейм/сек, 60 сек): 573,800 бичлэг алдагдалгүй. p50 ≈ 5 мс; 5 секундийн интервалын p99 12–600 мс-ийн хооронд хэлбэлзэнэ — Kafka producer-ийн `request-latency-max` ACK-ийн max-тай давхцаж байгаа тул local брокерийн (Docker/WSL диск) саатал; staging-д тусад нь хэмжинэ.
- Хүйтэн эхлэл: gateway асаад эхний секундүүдэд олон төхөөрөмж зэрэг ирэхэд ACK 1–4 сек (JIT + producer-ийн анхны бэлтгэл); 10 төхөөрөмжөөр «дулаацуулсны» дараа 1000 төхөөрөмж p99 8.6 мс.
- blackbox (1000, 10 сек тасралт), storm, malformed (5%): алдагдалгүй; эвдэрсэн пакетыг нэг ч хүлээн аваагүй, бүгд `raw.undecoded`-д.
- GT06, Wialon (1000 × 1 сек): алдагдалгүй, Kafka-д нэмэгдсэн = ACK авсан; Wialon blackbox (8 сек тасралт, `#B#`) алдагдалгүй; malformed 5% — хоёуланд нь хүлээн авсан 0.
- H02, GPS103, Ruptela (1000 × 1 сек): алдагдалгүй; Ruptela blackbox (60 сек) 59,686 бичлэг алдагдалгүй, malformed 5% — хүлээн авсан 0. H02/GPS103-д checksum байхгүй тул malformed туршилтгүй (`gateway-e2e.sh` татгалзана): эвдэрсэн цифр нь буруу координат болж орж болзошгүй — stream-ийн шүүлтүүр (хурд/үсрэлт) шаардлагатай.
- Meitrack (AAA, CCC), Fifotrack (A01, A03) (1000 × 1 сек): алдагдалгүй, Kafka-д нэмэгдсэн = ACK авсан; blackbox (500, 8 сек тасралт) CCC/A03 алдагдалгүй; malformed 5% — хүлээн авсан 0.
