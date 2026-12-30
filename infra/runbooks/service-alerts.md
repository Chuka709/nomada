# Үйлчилгээ, SLO-ийн анхааруулга

Дүрэм: `infra/monitoring/slo.rules.yaml`, `service.rules.yaml`. Зорилт, төсвийн тайлбар: `docs/18-slo.md`. Нөөцлөлтийнх: `backup-alerts.md`.

## Шинж тэмдэг
Дуудлага ирсэн. `critical` — хүн сэрээнэ, 5 минутад хариулна. `warning` — ажлын цагт.

## Нөлөөлөл
Эхлээд нэг зүйлийг тодорхойлно: **төхөөрөмжийн өгөгдөл алдагдаж байна уу?** Gateway баталгааг (ACK) зөвхөн Kafka-д бичсэний дараа
өгдөг тул gateway, Kafka унасан ч өгөгдөл төхөөрөмжийн санах ойд үлдэж, дараа нь ирнэ. Байршил хоцорсон нь алдагдсан гэсэн үг биш.

## Шалгах команд
Grafana → «Nomada: ажиллагаа ба SLO». Өгөгдөл урсах дарааллаар: gateway → Kafka → stream → API → вэб. Эхний эвдэрсэн шат нь шалтгаан,
түүнээс хойшхи анхааруулга нь үр дагавар.
```bash
curl -s <gateway>:9400/metrics | grep -E 'gateway_(connections|kafka_failures|inflight)'
curl -s <stream>:9401/metrics  | grep -E 'consumer_lag|dlq'
curl -s <relay>:9409/metrics   | grep relay_
curl -s <api>:9408/metrics     | grep -E 'api_requests_total.*code="(5..|timeout)"|api_db_pool'
curl -s <notify>:9403/metrics  | grep -E 'notify_(paused|oldest_due|database_up)'
```

## Засах алхам
Ихэнх осол өөрчлөлтийн дараа гардаг: сүүлийн 2 цагт release, тохиргооны өөрчлөлт орсон бол **эхлээд буцаана**, шалтгааныг дараа нь хайна.

| Анхааруулга | Юу болсон | Эхний алхам |
|---|---|---|
| SloBurnFast | Хэрэглэгчид одоо мэдэгдэж байна | `slo` шошго: `canary` → доорх CanaryFailing; `api` → самбарын «Алдаатай хаяг»; `position` → ConsumerLag; `notification` → NotifyBacklog. Осол нээнэ (`incident.md`) |
| SloBurnSlow | Бага боловч тасралтгүй алдаа | Самбарын «Алдаатай хаяг», хамгийн их давтагдсаныг засна |
| SloBudgetHalf | Сарын төсвийн тал зарцуулагдсан | Шинэ боломжийн release зогсоно, засвар л гарна. Багт мэдэгдэнэ |
| ServiceDown | Процесс хэмжүүр өгөхгүй | Процессын лог, санах ой (OOM). Дахин асаана |
| ServiceMissing | Prometheus үйлчилгээг огт олохгүй | Бүх хуулбар унасан, эсвэл хяналтын тохиргоо солигдсон |
| CanaryFailing | Гаднаас илгээсэн бичлэг API-д харагдахгүй | `canary_checks_total{result}`: `gateway_error`, `ack_timeout` → gateway, Kafka; `not_visible` → stream, Valkey; `api_error` → API |
| GatewayKafkaFailing | Kafka бичилт хүлээж авахгүй | Broker-ийн тоо, `min.insync.replicas`, дискний зай. Gateway-г дахин асаах шаардлагагүй |
| DevicesDisconnected | Холболтын тал нь тасарсан | Нэг оператор уу, бүгд үү (`operator`). Бүгд бол LB, DNS, сертификат, gateway. Нэг бол операторт мэдэгдэнэ |
| DevicesSilent | Холбоотой ч бичлэг ирэхгүй | Gateway-ийн `inflight`, Kafka. Түр зогсоод ихсэвэл төхөөрөмжүүд хуримтлуулснаа илгээж байгаа нь хэвийн |
| UndecodedPackets | Танигдахгүй пакет ихэссэн | Админ вэб → Танигдаагүй төхөөрөмж → Задраагүй пакет: протокол, шалтгаанаар. Түүхий хэвээр 30 хоног хадгална; decoder зассаны дараа `undecoded-reprocess.md` |
| ConsumerLag | Боловсруулалт хоцорсон | Хуулбар ажиллаж байгаа эсэх, ClickHouse, Valkey-ийн хурд. Буурч байвал хүлээнэ |
| StreamDlq | Мессеж боловсруулагдаагүй | Лог дахь шалтгаан; засвар гарсны дараа `dlq-replay` |
| OutboxStuck | Тохиргооны өөрчлөлт дамжихгүй | Relay ажиллаж байгаа эсэх, PostgreSQL, Kafka. Нэг л relay идэвхтэй байна |
| CentrifugoErrors | Бодит цагийн дамжуулалт алдаатай | Centrifugo-г шалгана. Вэб асуулгаар ажиллаж байгаа |
| NotifyBacklog | Анхааруулга хүргэгдэхгүй | `notify_paused` суваг уу, процесс уу. Гадны үйлчилгээнийх бол төлөвийн хуудсанд бичнэ |
| NotifyChannelPaused | SMTP, Telegram хариу өгөөгүй | Үйлчилгээ үзүүлэгчийн төлөв, нууц үг солигдсон эсэх. Сэргэмэгц өөрөө үргэлжилнэ |
| DatabaseUnreachable | notify, reports санд хүрэхгүй | PgBouncer, PostgreSQL. Primary унасан бол `postgres-restore.md`-ээс өмнө failover |
| ReportsQueue | Тайлан гацсан | ClickHouse-ийн ачаалал, нэг том тайлан бусдыг хааж байгаа эсэх |
| ApiPoolExhausted | Сангийн холболт хүрэлцэхгүй | Удаан асуулга (`pg_stat_activity`). Холболтын тоог шууд нэмэхгүй: шалтгаан нь ихэвчлэн удаан асуулга |
| ApiEventLoopSlow | API-ийн процесс хэт ачаалалтай | Хуулбар нэмнэ, сүүлийн release-ийг шалгана |

## Баталгаажуулах
Анхааруулга өөрөө унтарна. SloBurnFast зогссон ч зарцуулсан төсөв буцаж ирэхгүй: самбарын эхний мөрөөс үлдэгдлийг харна.

## Буцаах
Release-ийг өмнөх хувилбар руу. Migration-ийг буцаахгүй: өмнөх код шинэ бүтэцтэй ажилладаг байх ёстой.

## Хариуцагч
Дуудлагын инженер.
