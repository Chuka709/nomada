-- Төхөөрөмжийн холболтын түүх (M08, ADR-0046). Эх сурвалж: device.connections topic.
-- Нэг холболт нээлттэй байх зуур хэдэн удаа шинэчлэгдэнэ: sequence их мөр үлдэнэ. Merge хүртэл бүгд
-- харагдах тул асуулга connection_id-аар нэгтгэж argMax(…, sequence) авна.
-- disconnected_at NULL: нээлттэй, эсвэл gateway гэнэт унаж хаагдсан мэдээ ирээгүй (last_seen_at-аас мэднэ).
-- TTL нь last_seen_at-аар: сараас удаан тасраагүй холболт нээлттэй байхдаа устахгүй.
-- compat-test: test/int/tenant-purge.int.test.ts tenant_id-тай хүснэгтийг яг тоолдог; хуучин purge үед шинэ хүснэгт хоосон (ADR-0046, гарах дараалал)

-- migrate:up
CREATE TABLE device_connections
(
    tenant_id          UUID,
    unit_id            UUID,
    connected_at       DateTime64(3, 'UTC') CODEC(DoubleDelta, ZSTD(1)),
    connection_id      UUID CODEC(ZSTD(1)),
    last_seen_at       DateTime64(3, 'UTC') CODEC(DoubleDelta, ZSTD(1)),
    disconnected_at    Nullable(DateTime64(3, 'UTC')) CODEC(ZSTD(1)),
    close_reason       LowCardinality(String),
    messages           UInt32 CODEC(ZSTD(1)),
    records            UInt32 CODEC(ZSTD(1)),
    sequence           UInt32 CODEC(ZSTD(1)),
    device_identifier  String CODEC(ZSTD(1)),
    protocol           LowCardinality(String),
    gateway_instance   LowCardinality(String),
    site               LowCardinality(String),
    remote_address     String CODEC(ZSTD(1))
)
ENGINE = ReplacingMergeTree(sequence)
PARTITION BY toYYYYMMDD(connected_at)
ORDER BY (tenant_id, unit_id, connected_at, connection_id)
TTL toDateTime(last_seen_at) + INTERVAL 30 DAY
SETTINGS ttl_only_drop_parts = 1;

-- migrate:down
DROP TABLE device_connections;
