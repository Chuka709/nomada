-- Decode хийгдээгүй пакет (raw.undecoded) — M08 «Танигдаагүй төхөөрөмж», docs/12 DLQ.
-- Тайлбар: 20261216000100_raw_packets.sql (хадгалах хугацаа, payload_hex, ReplacingMergeTree).
-- Танигдаагүй төхөөрөмжид tenant/unit байхгүй — тэг UUID. ORDER BY нь танигчаар (жагсаалт, нэг
-- төхөөрөмжийн жишээ); tenant-ийн асуулгад tenant_id-аар шүүнэ. reason: undecoded_packet.proto-ийн
-- UndecodedReason, угтваргүй жижиг үсгээр (unknown_device, inactive_device, parse_error …).

-- migrate:up
CREATE TABLE undecoded_packets
(
    device_identifier  String,
    received_at        DateTime64(3, 'UTC') CODEC(DoubleDelta, ZSTD(1)),
    packet_id          UUID CODEC(ZSTD(1)),
    tenant_id          UUID,
    unit_id            UUID,
    reason             LowCardinality(String),
    detail             String CODEC(ZSTD(3)),
    decoder_version    LowCardinality(String),
    failed_at          DateTime64(3, 'UTC') CODEC(DoubleDelta, ZSTD(1)),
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
ORDER BY (device_identifier, received_at, packet_id)
TTL toDateTime(received_at) + INTERVAL 30 DAY
SETTINGS ttl_only_drop_parts = 1;

-- migrate:down
DROP TABLE undecoded_packets;
