-- Дахин задалж нөхсөн пакет (ADR-0044): `gateway reprocess` ижил пакетыг resolved_at-тай дахин бичнэ,
-- ReplacingMergeTree(inserted_at) сүүлийнхийг үлдээнэ. NULL: задраагүй хэвээр.
-- Merge хүртэл хоёр мөр зэрэг харагдана — асуулга packet_id-аар нэгтгэнэ.

-- migrate:up
ALTER TABLE undecoded_packets ADD COLUMN IF NOT EXISTS resolved_at Nullable(DateTime64(3, 'UTC'));

-- migrate:down
ALTER TABLE undecoded_packets DROP COLUMN IF EXISTS resolved_at;
