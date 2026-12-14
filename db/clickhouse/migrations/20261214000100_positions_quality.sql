-- Stream processor-ийн байршлын чанар (TelemetryRecord.quality, docs/12 «GPS-ийн чанар»):
-- OK, NO_POSITION, NO_FIX, OUT_OF_RANGE, JUMP, SPEED. OK биш цэгийг гүйлт, аялалд тооцохгүй.
-- '' = stream-ээс өмнө бичигдсэн мөр.

-- migrate:up
ALTER TABLE positions ADD COLUMN quality LowCardinality(String) DEFAULT '' AFTER valid;

-- migrate:down
ALTER TABLE positions DROP COLUMN quality;
