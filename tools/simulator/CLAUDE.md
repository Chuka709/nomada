# tools/simulator — төхөөрөмжийн симулятор (M08, Шат 0)

Java 21 + Netty. Хиймэл GPS төхөөрөмжүүдийг gateway руу TCP-ээр холбож, бодит протоколоор бичлэг илгээнэ; ACK-ийн хугацаа, алдагдлыг хэмжинэ. Gateway гараагүй үед `sink` (ACK буцаадаг туршилтын сервер)-тэй end-to-end ажиллана.

## Командууд
```bash
make dev-sim N=200                         # repo-ийн үндсээс: build + (gateway алга бол sink) + симулятор
./gradlew check                            # compile (Error Prone + NullAway, -Werror) + Spotless + тест
./gradlew spotlessApply                    # формат
./gradlew installDist                      # build/install/simulator/bin/simulator
build/install/simulator/bin/simulator run --help
build/install/simulator/bin/simulator sink --port=5027
```
Гарах код: `0` алдагдалгүй, `2` алдагдалтай (хаягдсан эсвэл ACK-гүй үлдсэн бичлэг), `1` алдаа.

## Бүтэц
| Багц | Агуулга |
|---|---|
| `teltonika/` | Codec 8 / 8E encoder+decoder, CRC-16/IBM. Тест: Traccar-ийн бодит пакетыг (Apache 2.0, `src/test/resources/teltonika/`) байт бүрээр дахин кодлох |
| `track/` | Суурилуулсан ойролцоо замууд (УБ хот, УБ–Дархан, УБ–Зуунмод, УБ–нисэх буудал), Luhn-тэй хиймэл IMEI (`00…` — туршилтын муж) |
| `client/` | `Simulation` (ramp, давтамж, хоослох шат, тайлан), `Device` (хар хайрцаг, нэг пакет нэг ACK, backoff+jitter) |
| `sink/` | Туршилтын сервер — **gateway биш**: Kafka-д бичихгүй, ACK-ийг шууд өгнө |

## Дүрэм
- Төхөөрөмжийн төлөв зөвхөн өөрийн event loop дээр өөрчлөгдөнө — түгжээ, blocking дуудлага бүү нэм.
- Протоколын encoder-ийг өөрчилбөл бодит пакетын round-trip тест ногоон байх ёстой. Шинэ протоколд адил: нийтэд нээлттэй лицензтэй бодит пакет + эх сурвалж/commit-ийг resource-ийн толгойд.
- `fixtures/`-ийг agent өөрчлөхгүй (хүн бодит төхөөрөмжөөс авна). Симулятор түүнийг зөвхөн уншина.
- Хамаарлын хувилбарыг `gradle/libs.versions.toml`-д яг бэхэлнэ; Gradle wrapper нь `distributionSha256Sum`-тай.

## Юу хийхгүй
- Бодит IMEI, бодит машины трек, production gateway-ийн хаягийг код, тест, тохиргоонд бичихгүй.
- `sink`-ийг gateway-ийн оронд ачааллын «баталгаа» гэж тайлагнахгүй — sink нь зөвхөн симулятор, сүлжээ, OS-ийн хязгаарыг хэмжинэ.

## Хязгаар
- Нэг эх IP-ээс нэг порт руу ~28k холболт (ephemeral порт) — их тоонд `--source-ips=127.0.0.2,127.0.0.3,…` (`simulate.sh` loopback-д автоматаар). `ulimit -n` ≥ N + 1024.
- Одоогоор Teltonika, `normal` горим. GT06, Wialon IPS, `blackbox`/`late`/`malformed`/`storm` горимууд дараагийн PR-уудад.
