# schemas/ — модулиудын гэрээ

Телеметрийн зам (Java), бизнес API (TypeScript), вэб, мобайл, гадны интеграц бүгд
эндээс код үүсгэнэ. Гэрээ эхэлж өөрчлөгдөж, код дараа нь дагана.

| Хэсэг | Формат | Хэн хэрэглэнэ |
|---|---|---|
| `proto/` | Protobuf (proto3) | Kafka мессеж: gateway, stream processor, бизнес API-ийн outbox |
| `openapi/v1/` | OpenAPI 3.1 | Нийтийн `/v1` REST: вэб, мобайл, харилцагчийн систем, SDK |
| `fixtures/` | JSON | Тест, баримтын жишээ; `make schemas-lint` схемийн эсрэг шалгана |

## Командууд

```bash
make schemas-lint                       # buf lint + format, fixture, OpenAPI lint
make schemas-breaking                   # origin/main-тэй харьцуулж эвдрэл шалгах
make schemas-breaking BASE=origin/xxx   # өөр салбартай
make schemas-gen                        # → schemas/gen/{java,ts} (commit хийхгүй)
```

Бүх хэрэгсэл docker image-ээр (digest-ээр бэхэлсэн, `Makefile`) ажиллана — local суулгалт шаардлагагүй.
`schemas-gen` нь buf.build-ийн remote plugin ашигладаг тул интернэт шаардана.

## Kafka topic ба мессеж

| Topic | Түлхүүр | Message |
|---|---|---|
| `raw.packets` | `unit_id` | `nomada.telemetry.v1.RawPacket` |
| `telemetry.decoded` | `unit_id` | `nomada.telemetry.v1.TelemetryRecord` |
| `telemetry.clean` | `unit_id` | `nomada.telemetry.v1.TelemetryRecord` (stream: давхардалгүй, `quality` тавьсан) |
| `raw.undecoded` | `device_identifier` | `nomada.telemetry.v1.UndecodedPacket` |
| `device.connections` | `unit_id` | `nomada.device.v1.DeviceConnection` (gateway: холбогдсон, салсан; ADR-0046) |
| `device.registry` (compacted) | `device_identifier` | `nomada.device.v1.DeviceRegistryEntry`; устгахад tombstone |
| `unit.sensors` (compacted) | `sensor_id` | `nomada.unit.v1.UnitSensor`; мэдрэгч, машиныг устгахад tombstone |
| `alert.rules` (compacted) | `rule_id` | `nomada.alert.v1.AlertRule`; унтраах, устгахад tombstone |
| `geofences` (compacted) | `geofence_id` | `nomada.alert.v1.Geofence`; устгахад tombstone |
| `alert.events` | `unit_id` | `nomada.alert.v1.AlertEvent` (stream alerts: эхэлсэн, дууссан) |
| `route.stops` (compacted) | `route_id` | `nomada.route.v1.RouteStops`; маршрутыг хянахаа болиход tombstone |
| `route.events` | `unit_id` | `nomada.route.v1.RouteEvent` (stream routes: цэгт ирсэн, явсан) |
| `integration.events` | — | Webhook payload (OpenAPI-д P2-т тодорхойлно) |

Serialization: Protobuf binary. Schema registry (Apicurio) прототипийн үед нэмэгдэнэ;
түүнээс өмнө нийцлийг зөвхөн `buf breaking` хамгаална.

## Өөрчлөх дүрэм

1. **Зөвхөн нэмнэ.** Шинэ талбар, шинэ message, шинэ enum утга, шинэ endpoint, шинэ
   optional параметр. Талбар устгах, дугаар/төрөл/нэр солих, required болгох нь эвдрэл —
   CI унана (`buf breaking` FILE дүрэм, `oasdiff`). Хариунд шинэ enum утга, `oneOf`-д шинэ төрөл нэмэхэд
   `oasdiff` зөвхөн анхааруулна (`openapi/oasdiff-levels.txt`): клиент танихгүй утга, төрлийг алдаа гэж үзэхгүй.
2. Талбар хэрэггүй болбол `deprecated = true` (proto) / `deprecated: true` (OpenAPI) тэмдэглэнэ,
   устгахгүй. Proto-д дугаарыг хэзээ ч дахин ашиглахгүй (`reserved`).
3. Жинхэнэ эвдрэл хэрэгтэй бол шинэ хувилбар: `nomada.telemetry.v2` / `/v2` (≥ 12 сар зэрэг, `docs/16`).
4. Нэгжийг талбарын нэрэнд: `speed_kmh`, `altitude_m`, `course_deg`, `radius_m`, `duration_s`.
5. Цаг: proto-д `google.protobuf.Timestamp`, OpenAPI-д ISO 8601 UTC.
6. Протоколын нэр (`protocol`) нь enum биш, жижиг үсгийн мөр (`teltonika`, `gt06`) —
   Traccar-ийн 200+ decoder-ийг схем өөрчлөхгүйгээр нэмнэ.
7. Түүхий `params`-ийг хэзээ ч хаяхгүй (`docs/03`).
8. Шинэ message эсвэл endpoint нэмэхэд `fixtures/`-д жишээ нэмнэ.

## Codegen

| Хэл | Plugin | Runtime сан (таарах ёстой) |
|---|---|---|
| Java | `buf.build/protocolbuffers/java:v36.2` | `com.google.protobuf:protobuf-java:4.36.x` |
| TypeScript | `buf.build/bufbuild/es:v2.17.0` | `@bufbuild/protobuf@2.17.x` |
| OpenAPI → TS client, SDK | API модуль үүсэхэд сонгоно | — |

Plugin болон runtime-ийн хувилбарыг хамт, гараар шинэчилнэ.
