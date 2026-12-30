-- ClickHouse-ийн «хурууны хээ»: сар (partition) бүрийн мөрийн тоо, агуулгын hash. FINAL биш: физик мөр бүр ижил байх ёстой.
-- cityHash64(*) нь аль нэг талбар NULL бол NULL буцааж, мөр чимээгүй алгасагдана — мөрийг бүхэлд нь RowBinary болгож hash-лана.
-- Гаралтыг гадна нь эрэмбэлнэ. Merge мөр давхардлыг арилгадаг тул харьцуулах зуур SYSTEM STOP MERGES (зөвхөн байгаа хүснэгтэд үйлчилнэ: RESTORE-ын дараа дахин).
-- Нөөцлөгдөж буй сервер дээр ажилладаг тул хүснэгтийг нэг нэгээр (UNION биш), нэг урсгалаар: санах ой бага.
SET max_threads = 1, max_block_size = 1024, use_uncompressed_cache = 0;
SELECT 'positions', _partition_id AS p, count(), sum(cityHash64(formatRowNoNewline('RowBinary', *))) FROM gps.positions GROUP BY p FORMAT TSV;
SELECT 'raw_packets', _partition_id AS p, count(), sum(cityHash64(formatRowNoNewline('RowBinary', *))) FROM gps.raw_packets GROUP BY p FORMAT TSV;
SELECT 'device_connections', _partition_id AS p, count(), sum(cityHash64(formatRowNoNewline('RowBinary', *))) FROM gps.device_connections GROUP BY p FORMAT TSV;
SELECT 'undecoded_packets', _partition_id AS p, count(), sum(cityHash64(formatRowNoNewline('RowBinary', *))) FROM gps.undecoded_packets GROUP BY p FORMAT TSV;
SELECT 'schema_migrations', _partition_id AS p, count(), sum(cityHash64(formatRowNoNewline('RowBinary', *))) FROM gps.schema_migrations GROUP BY p FORMAT TSV;
