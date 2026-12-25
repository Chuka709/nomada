# tools/simulator — төхөөрөмжийн симулятор (M08, Шат 0)

Java 21 + Netty. Хиймэл GPS төхөөрөмжүүдийг gateway руу TCP-ээр холбож, бодит протоколоор (Teltonika, GT06, Wialon IPS, H02, GPS103, Ruptela, Meitrack, Fifotrack) бичлэг илгээнэ; ACK-ийн хугацаа, алдагдлыг хэмжинэ. Gateway гараагүй үед `sink` (ACK буцаадаг туршилтын сервер)-тэй end-to-end ажиллана.

## Командууд
```bash
make dev-sim N=200 ARGS="--protocol=gt06"  # repo-ийн үндсээс: build + (gateway алга бол sink) + симулятор
make dev-sim-load                          # ачааллын шат (1k/5k/10k × протокол) → build/sim-load.md
./gradlew check                            # compile (Error Prone + NullAway, -Werror) + Spotless + тест
./gradlew spotlessApply                    # формат
./gradlew installDist                      # build/install/simulator/bin/simulator
build/install/simulator/bin/simulator run --protocol=wialon --help
build/install/simulator/bin/simulator sink # бүх протокол, анхдагч портуудад
```
Гарах код: `0` алдагдалгүй, `2` алдагдалтай (хаягдсан эсвэл ACK-гүй үлдсэн бичлэг), `1` алдаа (буруу аргумент орно), `4` gateway CRC эвдэрсэн пакетыг баталгаажуулсан (`malformed`). Ctrl-C ч хар хайрцгийг хоослоод мөн адил 0/2-оор гарна. `simulate.sh --sink` нь gateway байсан ч sink-ийн эсрэг ажиллана (CI).

## Протоколууд
| `--protocol` | Порт | Нэвтрэлт | Өгөгдөл → серверийн хариу | Нэг пакетад |
|---|---|---|---|---|
| `teltonika` (`--codec=8\|8e`) | 5027 | IMEI → `01` | AVL пакет → бичлэгийн тоо (4 байт) | ≤ 255 |
| `gt06` | 5023 | 0x01 → 0x01 (serial) | 0x12 байршил → **хариугүй** | 1 |
| `wialon` (IPS 2.0) | 5039 | `#L#` → `#AL#1` | `#D#` → `#AD#1`, `#B#` (хар хайрцаг) → `#AB#тоо` | ≤ 255 |
| `h02` (Sinotrack) | 5013 | байхгүй (ID мессеж бүрд) | `*HQ,…,V1,…#` → **хариугүй** | 1 |
| `gps103` (TK103/TK103B, `tk103b`) | 5001 | `##,imei:…,A;` → `LOAD` | `imei:…,tracker,…;` → **хариугүй** | 1 |
| `ruptela` | 5046 | байхгүй (IMEI пакет бүрд) | команд 1 → `64 01` (тоогүй, пакет бүрд) | ≤ 25 (Traccar-ийн 1024 байтын фрейм) |
| `meitrack` (`meitrack-aaa`) | 5020 | байхгүй (IMEI фрейм бүрд) | `$$…,AAA,…*XX` → **хариугүй** | 1 |
| `meitrack-ccc` | 5020 | байхгүй | `$$…,CCC,…` (52 байтын бичлэг) → `@@…,CCC,тоо*XX` | ≤ 40 |
| `fifotrack` (`fifotrack-a01`) | 5124 | байхгүй (IMEI мессеж бүрд) | `$$…,A01,…*XX` → **хариугүй** | 1 |
| `fifotrack-a03` | 5124 | байхгүй | `$$…,A03,…*XX` → `##…,index,A03,цаг*XX` | 1 |

GT06, H02, GPS103, Meitrack AAA, Fifotrack A01 сервер байршлыг баталгаажуулдаггүй: төхөөрөмж пакетыг TCP-д бичигдмэгц «хүргэгдсэн» гэж үзнэ (тайланд `"server_ack": false`). Замд тасарсан пакетын алдагдлыг зөвхөн серверийн тоо (sink/gateway) харуулна — энэ нь эдгээр протоколын сул тал. H02, GPS103-т checksum байхгүй тул `malformed` нь CRC-ийн оронд тоон талбарын нэг цифрийг `x` болгоно (gateway талбарыг шалгах ёстой).

Ruptela-гийн CRC-16/KERMIT-ийг Traccar-ийн бодит фрейм бүрээр (payload-ыг хамарна, big-endian) баталсан; Traccar-ийн frame decoder, `default.xml`-ийг энэ commit-д уншаагүй тул портууд нь Traccar-ийн нийтлэг дугаарлалт (H02-ийн бодит төхөөрөмжийн тохиргоонд ч 5013 харагдана).

## Горимууд (`--mode`)
| Горим | Юу хийнэ | Тохиргоо (анхдагч) | Тайланд |
|---|---|---|---|
| `normal` | Тогтмол илгээлт | — | — |
| `blackbox` | `--at` мөчид төхөөрөмжүүд `--outage` хугацаанд сүлжээгүй болж хар хайрцагт хуримтлуулна; сэргэхэд ойролцоо зэрэг (`--reconnect-min` доторх jitter) холбогдож багцаар хоосолно | `--at=10s --outage=30s --share=1` | `disrupted`, `reconnect_ms`, `flush_ms` |
| `storm` | `--at` мөчид бүгд нэг зэрэг тасарч тэр дороо дахин холбогдоно (gateway дахин асах) | `--at=10s --share=1` | `reconnect_ms`, `flush_ms`, `connect_failures` |
| `late` | Бичлэгийн хэсэг нь өнгөрсөн мөчийн байрлал, цагийн тэмдэгтэй (хоцорсон мессеж) | `--share=0.1 --late-by=1h` | `late` |
| `malformed` | Пакетын хэсгийн оронд дараагийн багцын CRC эвдэрсэн **хуулбарыг** илгээнэ. Gateway хаах, алдааны хариу эсвэл 0 бичлэгийн баталгаа өгөх ёстой (`rejected`); бичлэгтэй баталгаа бол `accepted`; 2 сек хариугүй бол `unanswered` болж төхөөрөмж өөрөө хаана. Бодит бичлэг буферт үлдэх тул алдагдахгүй. **GT06, H02, GPS103**: сервер өгөгдөлд хариулдаггүй тул хүлээж авсныг төхөөрөмж мэдэхгүй — зөвхөн серверийн тоо | `--share=0.01` | `malformed_sent`, `malformed_accepted` (> 0 бол exit 4, алдагдлаас түрүүлнэ), `malformed_rejected`, `malformed_unanswered` |

`reconnect_ms` — сүлжээ сэргэснээс тасарсан бүх төхөөрөмж дахин нэвтрэх хүртэл; `flush_ms` — сүлжээ сэргэснээс тасарсан төхөөрөмж бүр дахин нэвтрэх мөчийн хар хайрцгаа (тэр үед байсан бичлэгүүдийг) бүгдийг баталгаажуулах хүртэл (≥ `reconnect_ms`; шинэ бичлэг нэмэгдсээр байсан ч зөв). Хэмжээгүй бол `-1`. Нэвтрэлтгүй протоколд (H02, Ruptela) «дахин нэвтрэх» = TCP холболт; gateway өгөгдлийг хүлээж авсныг `flush_ms` харуулна. Тэдгээрт backoff-ыг TCP холболт биш, анхны хүргэлт тэглэнэ. `--at + --outage` нь `--duration`-аас бага, `--at` нь бүх төхөөрөмж холбогдох хугацаанаас (`count / --ramp`) их байх ёстой.

## Ачааллын хэмжилт
`make dev-sim-load ARGS="--steps='1000 10000 30000' --duration=2m"` — протокол бүрд N-ийг өсгөж, sink-ийн эсрэг ажиллуулаад Markdown хүснэгт (үүссэн/баталгаажсан, ACK p50/p99/max, тасралт, симуляторын RSS) гаргана. Sink-ийн эсрэг тоо нь **симуляторын** чадварыг харуулна (gateway-ийн биш). Gateway гарсны дараа нэг протоколоор (`--no-sink --protocols=teltonika --port=5027`; порт сонсохгүй бол sink асаалгүй алдаа өгнө) түүний эсрэг ажиллуулж, тоог PR/ADR-д хавсаргана.

Sink биш, бүтэн замыг (Kafka, stream, ClickHouse, Valkey, Centrifugo) хэмжих бол `make dev-load` (`docs/15-performance.md`). `--source-ips`-ийн IP бүрд ≤ 25,000 холболт; олон IP нэг гарах портыг хуваалцана (`Transport.sharePorts`).

## Канар (`canary`)
`make dev-canary` (`scripts/dev/canary.sh`) эсвэл `simulator canary --unit-id=<uuid>`: `--interval` (30s) тутам нэг бичлэг илгээж ACK-ийг (`--ack-timeout`), дараа нь нийтийн API-д `GET /v1/states`-д харагдахыг (`--visible-timeout`, 0.5 сек тутам) шалгана (docs/11 «Синтетик шалгалт»).
- Бичлэгийг төхөөрөмжийн цаг (секунд) ба шалгалт бүрт өөр байршлаар таньдаг. Тиймээс ижил машинд өөр төхөөрөмж бичсэн ч буруу «амжилт» гарахгүй.
- Үр дүн: `ok`, `ack_timeout`, `gateway_error`, `not_visible`, `api_error`. Prometheus `:9402/metrics`: `canary_checks_total{result}`, `canary_ack_latency_seconds`, `canary_e2e_latency_seconds`, `canary_last_success_timestamp_seconds`. Анхааруулга: `time() - canary_last_success_timestamp_seconds > 120`.
- Нууц нь зөвхөн орчны хувьсагчаас: `CANARY_CLIENT_SECRET` (client_credentials, production) эсвэл `CANARY_USERNAME` + `CANARY_PASSWORD` (local `gps-dev-cli`).
- `--count=N` бол N шалгалтын дараа зогсоно; аль нэг нь амжилтгүй бол гарах код 5.
- Канар нь blocking socket-тэй, тусдаа thread-д ажилладаг. `client/`-ийн event loop-ийн дүрэм үүнд хамаарахгүй, учир нь 30 сек тутам ганц холболт.

## Дахин тоглуулах (`replay`)
`simulator replay --file=<машин>.wln --imei=<бүртгэлтэй IMEI> [--batch=100] [--speed=0] [--from=… --to=…]` — Wialon-ы Messages самбараас экспортолсон `.wln`-ийг gateway-ийн Wialon IPS порт (5039) руу `#B#` багцаар илгээнэ; бичлэг бүрийн ACK-ийг хүлээнэ. Бодит машины түүхийг pipeline-аар дамжуулж Wialon-ы тайлантай (аялал, зогсолт, хурд хэтрэлт) харьцуулахад.
- Бүх параметр (`io_*`, түлш, хүчдэл, текст) IPS параметр болж хүрнэ; `ALT`, `SATS`, `hdop` бичлэгийн талбарт. Teltonika-гийн `io_239`-ыг мөн `ign` болгоно.
- `--speed=0` — ACK зөвшөөрөх хэрээр хурдан (40k бичлэг ≈ 30 сек local-д); `--speed=60` — 1 цагийг 1 минутад (завсарлага ≤ 5 сек).
- IMEI-г эхлээд идэвхтэй машинд `protocol: wialon`-оор суурилуулна; эс тэгвээс gateway нэвтрэлтийн үед холболтыг хаана.
- **Бодит экспортын файлыг repo-д бүү хадгал** (repo нийтэд нээлттэй) — тест нь хиймэл мөр ашиглана.

## Бүтэц
| Багц | Агуулга |
|---|---|
| `proto/` | `Protocol` (клиент сесс, серверийн хариуны үйл явдал), `Fix` (протоколоос үл хамаарах бичлэг), `Protocols.byName` |
| `teltonika/`, `gt06/`, `wialon/`, `h02/`, `gps103/`, `ruptela/`, `meitrack/`, `fifotrack/` | Encoder+decoder, CRC (16/IBM, ITU/X-25, 16/ARC, 16/KERMIT; H02, GPS103 — checksum-гүй). Тест: Traccar-ийн бодит пакет (Apache 2.0, `src/test/resources/<протокол>/`, commit бэхэлсэн) |
| `track/` | Суурилуулсан ойролцоо замууд (УБ хот, УБ–Дархан, УБ–Зуунмод, УБ–нисэх буудал), Luhn-тэй хиймэл IMEI (`00…` — туршилтын муж) |
| `client/` | `Simulation` (ramp, давтамж, тасралт, хоослох шат, тайлан), `Device` (хар хайрцаг, нэг пакет нэг баталгаа, backoff+jitter, горимууд), `Scenario` |
| `sink/` | Туршилтын сервер — **gateway биш**: Kafka-д бичихгүй, ACK-ийг шууд өгнө. Протокол бүрд handler |
| `canary/` | `CanaryDevice` (blocking TCP, `Protocol`-ыг дахин ашиглана), `StateApi` (OIDC token + `/v1/states`), `Canary` (нэг шалгалт), `CanaryMetrics` |

## Дүрэм
- Төхөөрөмжийн төлөв зөвхөн өөрийн event loop дээр өөрчлөгдөнө — түгжээ, blocking дуудлага бүү нэм.
- Протоколын encoder-ийг өөрчилбөл бодит пакетын round-trip тест ногоон байх ёстой. Шинэ протоколд адил: нийтэд нээлттэй лицензтэй бодит пакет + эх сурвалж/commit-ийг resource-ийн толгойд; `Protocol`-ыг хэрэгжүүлж, `Protocols`, `SinkServer`, `simulate.sh`-ийн портын хүснэгтэд нэмнэ.
- `fixtures/`-ийг agent өөрчлөхгүй (хүн бодит төхөөрөмжөөс авна). Симулятор түүнийг зөвхөн уншина.
- Хамаарлын хувилбарыг `gradle/libs.versions.toml`-д яг бэхэлнэ; Gradle wrapper нь `distributionSha256Sum`-тай.

## Юу хийхгүй
- Бодит IMEI, бодит машины трек, production gateway-ийн хаягийг код, тест, тохиргоонд бичихгүй.
- `sink`-ийг gateway-ийн оронд ачааллын «баталгаа» гэж тайлагнахгүй — sink нь зөвхөн симулятор, сүлжээ, OS-ийн хязгаарыг хэмжинэ.

## Хязгаар
- Нэг эх IP-ээс нэг порт руу ~28k холболт (ephemeral порт) — их тоонд `--source-ips=127.0.0.2,127.0.0.3,…` (`simulate.sh` loopback-д автоматаар). `ulimit -n` ≥ N + 1024.
- Нэг ажиллагаанд нэг протокол. GT06-ийн heartbeat (0x13), 0x22 (GT06N), 0x7979 урт пакетыг илгээхгүй. H02-ийн хоёртын (`$`) хэлбэр, heartbeat; GPS103-ийн heartbeat, `L` (зөвхөн үүрэн сүлжээ), OBD; Ruptela-гийн өргөтгөсөн бичлэг (команд 68, sink хүлээн авна), heartbeat, identification-ийг илгээхгүй. Meitrack-ийн CCE, зураг (D00/D03); Fifotrack-ийн A00, GPS-гүй A03, зураг (D05/D06)-ийг илгээхгүй.
- Нэг ажиллагаанд нэг горим, нэг тасралт (`blackbox`/`storm` давтагдахгүй).
- `malformed` нь нэг битийн CRC алдаа (H02, GPS103 — нэг цифр `x`). Урт талбарыг эвдэх, протоколын бус хог илгээх зэрэг хүнд тохиолдол алга.
- `late` нь зөвхөн цагийн тэмдэг: бичлэг өөрөө хоцролгүй илгээгдэнэ (хоцролтыг `blackbox` үүсгэнэ).
