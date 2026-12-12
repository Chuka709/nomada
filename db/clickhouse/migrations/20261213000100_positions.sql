-- Байршил, IO-ийн түүх (ADR 0001, docs/15 «ClickHouse»). Эх сурвалж: telemetry.decoded
-- (nomada.telemetry.v1.TelemetryRecord), stream processor-ийн sink багцаар бичнэ (≥ 10k мөр / 1 сек).
--
-- * ReplacingMergeTree(inserted_at): дахин илгээсэн/хоёр DC-д ирсэн бичлэгийг ORDER BY түлхүүрээр
--   нэгтгэнэ (docs/12). Асуулга давхардлыг тэвчих эсвэл FINAL/argMax ашиглана.
-- * TTL 2 жил = хамгийн урт тариф. Tenant/тарифын хадгалах хугацааг тусдаа job хэрэгжүүлнэ.
-- * params (ParamValue oneof): double → params_float; int64, bool(0/1) → params_int;
--   uint64 (int64-д багтахгүй), string, bytes (base64) → params_str.
-- * Production: ReplicatedReplacingMergeTree + ON CLUSTER — DC/кластерын топологи шийдэгдэхэд
--   ADR-аар (local нэг node).

-- migrate:up
CREATE TABLE positions
(
    tenant_id          UUID,
    unit_id            UUID,
    device_time        DateTime64(3, 'UTC') CODEC(DoubleDelta, ZSTD(1)),
    server_time        DateTime64(3, 'UTC') CODEC(DoubleDelta, ZSTD(1)),
    device_time_status LowCardinality(String),
    protocol           LowCardinality(String),
    packet_id          UUID CODEC(ZSTD(1)),
    record_index       UInt16,
    has_position       Bool,
    latitude           Float64 CODEC(Gorilla, ZSTD(1)),
    longitude          Float64 CODEC(Gorilla, ZSTD(1)),
    altitude_m         Nullable(Float32) CODEC(ZSTD(1)),
    speed_kmh          Nullable(Float32) CODEC(ZSTD(1)),
    course_deg         Nullable(UInt16) CODEC(ZSTD(1)),
    satellites         Nullable(UInt8) CODEC(ZSTD(1)),
    hdop               Nullable(Float32) CODEC(ZSTD(1)),
    valid              Bool,
    ignition           Nullable(Bool),
    params_float       Map(LowCardinality(String), Float64) CODEC(ZSTD(1)),
    params_int         Map(LowCardinality(String), Int64) CODEC(ZSTD(1)),
    params_str         Map(LowCardinality(String), String) CODEC(ZSTD(1)),
    trace_id           String CODEC(ZSTD(1)),
    inserted_at        DateTime64(3, 'UTC') DEFAULT now64(3) CODEC(DoubleDelta, ZSTD(1))
)
ENGINE = ReplacingMergeTree(inserted_at)
PARTITION BY toYYYYMM(device_time)
ORDER BY (tenant_id, unit_id, device_time)
TTL toDateTime(device_time) + INTERVAL 2 YEAR
SETTINGS ttl_only_drop_parts = 1;

-- migrate:down
DROP TABLE positions;
