# tools/simulator — төхөөрөмжийн симулятор (M08, Шат 0)

Java 21 + Netty. Хиймэл GPS төхөөрөмжүүдийг gateway руу TCP-ээр холбож, бодит протоколоор (Teltonika, GT06, Wialon IPS) бичлэг илгээнэ; ACK-ийн хугацаа, алдагдлыг хэмжинэ. Gateway гараагүй үед `sink` (ACK буцаадаг туршилтын сервер)-тэй end-to-end ажиллана.

## Командууд
```bash
make dev-sim N=200 ARGS="--protocol=gt06"  # repo-ийн үндсээс: build + (gateway алга бол sink) + симулятор
./gradlew check                            # compile (Error Prone + NullAway, -Werror) + Spotless + тест
./gradlew spotlessApply                    # формат
./gradlew installDist                      # build/install/simulator/bin/simulator
build/install/simulator/bin/simulator run --protocol=wialon --help
build/install/simulator/bin/simulator sink # бүх протокол, анхдагч портуудад
```
Гарах код: `0` алдагдалгүй, `2` алдагдалтай (хаягдсан эсвэл ACK-гүй үлдсэн бичлэг), `1` алдаа (буруу аргумент орно). Ctrl-C ч хар хайрцгийг хоослоод мөн адил 0/2-оор гарна. `simulate.sh --sink` нь gateway байсан ч sink-ийн эсрэг ажиллана (CI).

## Протоколууд
| `--protocol` | Порт | Нэвтрэлт | Өгөгдөл → серверийн хариу | Нэг пакетад |
|---|---|---|---|---|
| `teltonika` (`--codec=8\|8e`) | 5027 | IMEI → `01` | AVL пакет → бичлэгийн тоо (4 байт) | ≤ 255 |
| `gt06` | 5023 | 0x01 → 0x01 (serial) | 0x12 байршил → **хариугүй** | 1 |
| `wialon` (IPS 2.0) | 5039 | `#L#` → `#AL#1` | `#D#` → `#AD#1`, `#B#` (хар хайрцаг) → `#AB#тоо` | ≤ 255 |

GT06 сервер байршлыг баталгаажуулдаггүй: төхөөрөмж пакетыг TCP-д бичигдмэгц «хүргэгдсэн» гэж үзнэ (тайланд `"server_ack": false`). Замд тасарсан пакетын алдагдлыг зөвхөн серверийн тоо (sink/gateway) харуулна — энэ нь бодит GT06-ийн сул тал.

## Бүтэц
| Багц | Агуулга |
|---|---|
| `proto/` | `Protocol` (клиент сесс, серверийн хариуны үйл явдал), `Fix` (протоколоос үл хамаарах бичлэг), `Protocols.byName` |
| `teltonika/`, `gt06/`, `wialon/` | Encoder+decoder, CRC (16/IBM, ITU/X-25, 16/ARC). Тест: Traccar-ийн бодит пакет (Apache 2.0, `src/test/resources/<протокол>/`, commit бэхэлсэн) |
| `track/` | Суурилуулсан ойролцоо замууд (УБ хот, УБ–Дархан, УБ–Зуунмод, УБ–нисэх буудал), Luhn-тэй хиймэл IMEI (`00…` — туршилтын муж) |
| `client/` | `Simulation` (ramp, давтамж, хоослох шат, тайлан), `Device` (хар хайрцаг, нэг пакет нэг баталгаа, backoff+jitter) |
| `sink/` | Туршилтын сервер — **gateway биш**: Kafka-д бичихгүй, ACK-ийг шууд өгнө. Протокол бүрд handler |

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
- Нэг ажиллагаанд нэг протокол. GT06-ийн heartbeat (0x13), 0x22 (GT06N), 0x7979 урт пакетыг илгээхгүй.
- Одоогоор `normal` горим. `blackbox`/`late`/`malformed`/`storm` горимууд дараагийн PR-д.
