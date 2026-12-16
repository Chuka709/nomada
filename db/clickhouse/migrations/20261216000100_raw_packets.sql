-- Түүхий пакет (M08 «Түүхий мессеж харагч») ба decode хийгдээгүй пакет (M08 «Танигдаагүй төхөөрөмж»,
-- docs/12 DLQ). Эх сурвалж: raw.packets (nomada.telemetry.v1.RawPacket), raw.undecoded
-- (nomada.telemetry.v1.UndecodedPacket); stream-ийн ClickHouse sink багцаар бичнэ.
--
-- * Хадгалах хугацаа 30 хоног (docs/03, docs/04 «түүхий пакет — 30 хоног»). Өдрийн partition тул TTL нь
--   бүтэн part устгана (ttl_only_drop_parts).
-- * payload_hex: төхөөрөмжийн байт, hex (том үсэг). JSONEachRow-д binary найдвартай дамжихгүй; харагч hex
--   харуулна, ZSTD давтагдсан hex-ийг сайн шахна.
-- * ReplacingMergeTree(inserted_at): sink-ийн дахин оролдлого ижил packet_id-тай мөрийг дахин бичнэ —
--   ORDER BY-ийн төгсгөлийн packet_id-аар нэгтгэнэ.
-- * undecoded_packets: 20261216000200 (ClickHouse HTTP нэг хүсэлтэд нэг statement).

-- migrate:up
CREATE TABLE raw_packets
(
    tenant_id          UUID,
    unit_id            UUID,
    received_at        DateTime64(3, 'UTC') CODEC(DoubleDelta, ZSTD(1)),
    packet_id          UUID CODEC(ZSTD(1)),
    device_identifier  String CODEC(ZSTD(1)),
    protocol           LowCardinality(String),
    transport          LowCardinality(String),
    payload_hex        String CODEC(ZSTD(3)),
    gateway_instance   LowCardinality(String),
    site               LowCardinality(String),
    remote_address     String CODEC(ZSTD(1)),
    trace_id           String CODEC(ZSTD(1)),
    inserted_at        DateTime64(3, 'UTC') DEFAULT now64(3) CODEC(DoubleDelta, ZSTD(1))
)
ENGINE = ReplacingMergeTree(inserted_at)
PARTITION BY toYYYYMMDD(received_at)
ORDER BY (tenant_id, unit_id, received_at, packet_id)
TTL toDateTime(received_at) + INTERVAL 30 DAY
SETTINGS ttl_only_drop_parts = 1;

-- migrate:down
DROP TABLE raw_packets;
