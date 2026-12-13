# gateway — төхөөрөмжийн gateway (M08, Шат 0)

Java 21 + Netty. Төхөөрөмжийн TCP холболтыг хүлээн авч, Traccar-ийн decoder-оор задлаад Kafka руу (`acks=all`) бичнэ; **зөвхөн Kafka баталгаажуулсны дараа** төхөөрөмжид ACK буцаана (дүрэм №2, ADR-0003). Одоогоор **Teltonika** (TCP, codec 8/8E/16/12/13, порт 5027); бусад протокол дараагийн PR-уудад.

## Командууд
```bash
make dev-up-telemetry && make dev-seed      # Kafka + topic (repo-ийн үндсээс)
make dev-gateway REGISTER=200               # build + симуляторын 200 IMEI-г бүртгээд ажиллуулна
make dev-sim N=200                          # симулятор → gateway (5027)
./scripts/dev/gateway-e2e.sh 1000 --duration=30s   # симулятор → gateway → Kafka, алдагдал/Kafka-гийн тоог шалгана
./gradlew check                             # compile (Error Prone + NullAway, -Werror) + Spotless + тест (Docker байвал Kafka-тай)
./gradlew spotlessApply                     # формат
build/install/gateway/bin/gateway run --help
build/install/gateway/bin/gateway register --count=1000 [--imei-base=…] [--inactive|--delete]   # зөвхөн local dev
```
Ctrl-C (SIGTERM): шинэ холболт хүлээхгүй, одоогийн холболтоос шинэ фрейм уншихгүй → Kafka-гийн баталгааг хүлээж буй фреймийн ACK-ийг дуусгана (`--shutdown-timeout`) → хаана.

## Бүтэц
| Зам | Юу |
|---|---|
| `traccar/src/upstream/java` | Traccar-ийн файлууд **өөрчлөлтгүй** (`traccar/upstream.txt`-ийн commit, лицензийн толгойтой). **Гараар бүү засварла** — `traccar/sync.sh` дарж бичнэ, CI шалгана. |
| `traccar/src/shim/java` | Traccar серверийн ангиудын (Config, ConnectionManager, DeviceSession, CacheManager, …) ижил нэртэй, хамгийн бага орлуулагч — decoder өөрчлөлтгүй compile болно. Энд манай код. |
| `traccar/` модуль | Error Prone/NullAway/-Werror-гүй (upstream код). `LICENSE.txt`, `NOTICE` jar-ын META-INF-д. |
| `src/main/java/mn/nomada/gateway` | Манай код (Error Prone + NullAway `-Werror`). |
| `pipeline/FrameGate` | **Гол handler.** Decoder-ийн бичсэн ACK-ийг барьж, фреймийн Kafka бичлэг бүгд баталгаажсаны дараа фреймийн дарааллаар явуулна; хүлээх үед `autoRead=false`. Kafka алдаа → ACK-гүй хаана (төхөөрөмж дахин илгээнэ). |
| `pipeline/Messages` | Traccar `Position` → `TelemetryRecord` (хурд knot → км/ц, бүх атрибут `params`-д, cell tower/Wi-Fi нь `params["network"]` JSON), `RawPacket`, `UndecodedPacket`. |
| `protocol/*Spec` | Протокол бүрийн тохиргоо: frame decoder, Traccar decoder, CRC шалгалт (Traccar Teltonika-гийн CRC-г шалгадаггүй), keepalive. |
| `registry/` | `device.registry` (compacted)-ийг эхнээс уншиж санах ойд; порт нээхээс өмнө дуусна. |
| Protobuf | `../schemas/proto`-оос build бүрд (`build/generated`, commit хийхгүй). protoc = `protobuf` хувилбар (`buf.gen.yaml`-тэй хамт шинэчил). |

## Фрейм бүрийн шийдвэр (`FrameGate.plan`)
| Нөхцөл | Kafka | Төхөөрөмжид |
|---|---|---|
| Бүртгэлтэй, идэвхтэй, өгөгдөлтэй | `raw.packets` + бичлэг бүр `telemetry.decoded` (түлхүүр unit_id); координат хүрээнээс гадуур бол тэр бичлэгийн оронд `raw.undecoded` (INVALID_VALUE) | Бүгд баталгаажсаны дараа decoder-ийн ACK |
| Нэвтрэлт (бүртгэлтэй) / keepalive `0xFF` | — | Шууд (дарааллаараа) |
| Бүртгэлгүй / идэвхгүй IMEI | `raw.undecoded` (UNKNOWN/INACTIVE_DEVICE, түлхүүр IMEI) | Traccar-ийн татгалзал (`0`), дараа нь хаана |
| Холболтын дунд идэвхгүй болсон, нэвтрэлтгүй өгөгдөл | `raw.undecoded` | ACK-гүй хаана |
| CRC буруу / decode алдаа | `raw.undecoded` (CRC_MISMATCH / PARSE_ERROR) | ACK-гүй хаана |
| Нэвтэрсэн холболт дээр бүртгэлгүй өөр IMEI | `raw.undecoded` (шинэ IMEI-ээр); өмнөх сесс цэвэрлэгдэнэ | Traccar-ийн татгалзал, дараа нь хаана |
| Фреймийн хил эвдэрсэн (хэт урт, сөрөг урт) | `raw.undecoded` (PARSE_ERROR, хоосон payload — байтыг салгах боломжгүй) | ACK-гүй шууд хаана |

ACK алдагдвал (холболт тасарсан) төхөөрөмж дахин илгээнэ → Kafka-д давхардал үүсч болно; dedupe нь stream-д (docs/12). Traccar зарим Teltonika загварыг зөвхөн төхөөрөмжийн тохиргоотой (`decoder.extended`, загвар) задалдаг — registry-д загвар/тохиргоо одоохондоо алга, ийм пакет PARSE_ERROR болно.

## Шинэ протокол нэмэх
1. `traccar/upstream.txt`-д decoder (ба frame decoder)-ийг нэмээд `traccar/sync.sh`; compile алдаанаас хамаарлыг нэмнэ, серверийн анги бол `src/shim`-д орлуулагч.
2. `protocol/<Нэр>Spec` (порт = docs/17-ийн хүснэгт, CRC шалгалт, keepalive) → `Main`-д bind.
3. Тест: Traccar-ийн бодит пакет (`src/test/resources/<протокол>/`), `FrameGateTest`-ийн загвараар ACK-ийн дараалал, CRC, бүртгэлгүй төхөөрөмж.
4. `scripts/dev/simulate.sh`-ийн `GATEWAY_PROTOCOLS`-д нэмж, `gateway-e2e.sh`-ээр шалгана.

## Хэмжилт (local, 16 цөм WSL2: симулятор + gateway + Kafka 1 брокер нэг машин дээр)
- 1000 төхөөрөмж × 1 сек: алдагдалгүй; Kafka-д нэмэгдсэн тоо = ACK авсан тоо. Gateway-ийн ACK (уншсанаас ACK бичих хүртэл) тогтвортой үед p50 ≈ 4–5 мс, p99 ≈ 8–13 мс.
- 10,000 төхөөрөмж × 1 сек (~10k фрейм/сек, 60 сек): 573,800 бичлэг алдагдалгүй. p50 ≈ 5 мс; 5 секундийн интервалын p99 12–600 мс-ийн хооронд хэлбэлзэнэ — Kafka producer-ийн `request-latency-max` ACK-ийн max-тай давхцаж байгаа тул local брокерийн (Docker/WSL диск) саатал; staging-д тусад нь хэмжинэ.
- Хүйтэн эхлэл: gateway асаад эхний секундүүдэд олон төхөөрөмж зэрэг ирэхэд ACK 1–4 сек (JIT + producer-ийн анхны бэлтгэл); 10 төхөөрөмжөөр «дулаацуулсны» дараа 1000 төхөөрөмж p99 8.6 мс.
- blackbox (1000, 10 сек тасралт), storm, malformed (5%): алдагдалгүй; эвдэрсэн пакетыг нэг ч хүлээн аваагүй, бүгд `raw.undecoded`-д.
