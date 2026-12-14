-- ADR-0010: ижил device_time-тай, өөр агуулгатай бичлэгийг ReplacingMergeTree нэгтгэж устгахгүйн тулд
-- эрэмбийн түлхүүрийн төгсгөлд stream-ийн агуулгын хэш (DedupeKey). Primary key өөрчлөгдөхгүй.
-- DEFAULT илэрхийлэл бичихгүй: ClickHouse эрэмбийн түлхүүрт DEFAULT-тай шинэ баганыг хориглодог.
-- Төрлийн анхдагч 0 = stream-ээс өмнө бичигдсэн мөр.
--
-- down: түлхүүрийн баганыг нэг ALTER-аар хасаж, устгах боломжгүй (ClickHouse өмнөх metadata-аар шалгадаг),
-- dbmate-ийн ClickHouse драйвер нэг statement л ажиллуулна. Тиймээс хүснэгтийг өмнөх бүтцээр
-- (…000100 + …000100_quality) өгөгдөлтэй нь дахин бичнэ (CREATE OR REPLACE … AS SELECT, Atomic DB-д
-- атомаар солигдоно). Шат 0-ийн хэмжээнд хурдан; production-ийн тэрбум мөрт ашиглахгүй — тэр үед шинэ ADR.

-- migrate:up
ALTER TABLE positions
    ADD COLUMN dedupe_hash UInt64 AFTER record_index,
    MODIFY ORDER BY (tenant_id, unit_id, device_time, dedupe_hash);

-- migrate:down
CREATE OR REPLACE TABLE positions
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
    quality            LowCardinality(String) DEFAULT '',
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
SETTINGS ttl_only_drop_parts = 1
AS SELECT * EXCEPT (dedupe_hash) FROM positions;
