-- Байршлын хаяг (20270216000100): баг/хороо, гудамж, геозон, эрх. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;
CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;

-- Ачаалсан жинхэнэ өгөгдлөөс хамаарахгүй.
DELETE FROM app.geo_areas;
DELETE FROM app.geo_streets;
SELECT pg_temp.expect_eq(app.address(47.9, 106.9), NULL, 'ачаалаагүй: хаяггүй, алдаагүй');
INSERT INTO app.geo_areas VALUES
  (3, 'Улаанбаатар', ST_MakeEnvelope(106, 47, 108, 49, 4326)),
  (2, 'СБД', ST_MakeEnvelope(106.8, 47.8, 107, 48, 4326)),
  (1, 'СБД, 8-р хороо', ST_MakeEnvelope(106.89, 47.89, 106.91, 47.91, 4326));
INSERT INTO app.geo_streets VALUES
  ('Их тойруу', ST_SetSRID(ST_MakeLine(ST_MakePoint(106.895, 47.9003), ST_MakePoint(106.905, 47.9003)), 4326)),
  ('Бага тойруу', ST_SetSRID(ST_MakeLine(ST_MakePoint(106.895, 47.9001), ST_MakePoint(106.905, 47.9001)), 4326));
SELECT pg_temp.expect_eq(app.address(47.9, 106.9), 'СБД, 8-р хороо, Бага тойруу', 'хаяг: ойрын гудамж');
SELECT pg_temp.expect_eq(app.address(47.9008, 106.9), 'СБД, 8-р хороо, Их тойруу', 'хаяг: 56 м');
SELECT pg_temp.expect_eq(app.address(47.9009, 106.9), 'СБД, 8-р хороо', 'хаяг: 67 м-т гудамжгүй');
SELECT pg_temp.expect_eq(app.address(47.95, 106.9), 'СБД', 'хаяг: хорооны хилгүй газар дүүргээр');
SELECT pg_temp.expect_eq(app.address(48.5, 106.5), 'Улаанбаатар', 'хаяг: сумын хилгүй газар аймгаар');
SELECT pg_temp.expect_eq(app.address(39.9, 116.4), NULL, 'хаяг: Монголоос гадуур');
SELECT pg_temp.expect_eq(app.address(NULL, NULL), NULL, 'хаяг: байршилгүй');

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('ad000000-0000-7000-8000-000000000001', 'Хаяг А', 10), ('ad000000-0000-7000-8000-000000000002', 'Хаяг Б', 10);
INSERT INTO geofences (tenant_id, name, kind, geometry, radius_m, width_m) VALUES
  ('ad000000-0000-7000-8000-000000000001', 'Хот', 'circle', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 9000, NULL),
  ('ad000000-0000-7000-8000-000000000001', 'Агуулах', 'polygon', ST_MakeEnvelope(106.899, 47.899, 106.901, 47.901, 4326), NULL, NULL),
  ('ad000000-0000-7000-8000-000000000002', 'Б-гийн газар', 'circle', ST_SetSRID(ST_MakePoint(100, 45), 4326), 500, NULL);
SELECT pg_temp.expect_eq(app.geofence_place('ad000000-0000-7000-8000-000000000002', 47.9, 106.9), 'СБД, 8-р хороо',
  '{place}: ойр геозонгүй бол хороо, гудамжгүй');

SELECT set_config('app.tenant_id', 'ad000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq(app.address(47.9, 106.9), 'СБД, 8-р хороо, Бага тойруу', 'gps_app: хаяг');
SELECT pg_temp.expect_eq(app.geofence_at('ad000000-0000-7000-8000-000000000001', 47.9, 106.9), 'Агуулах', 'геозон: давхацсанаас жижиг нь');
SELECT pg_temp.expect_eq(app.geofence_at('ad000000-0000-7000-8000-000000000001', 47.93, 106.9), 'Хот', 'геозон: тойргийн дотор');
SELECT pg_temp.expect_eq(app.geofence_at('ad000000-0000-7000-8000-000000000001', 48.5, 106.9), NULL, 'геозон: гадна');
SELECT pg_temp.expect_eq(app.geofence_at('ad000000-0000-7000-8000-000000000002', 45, 100), NULL, 'геозон: өөр байгууллагынх RLS-ээр хаалттай');
RESET ROLE;
SELECT pg_temp.expect_eq(has_table_privilege('gps_app', 'app.geo_areas', 'INSERT, UPDATE, DELETE')::text, 'false', 'gps_app өөрчлөхгүй');
SELECT pg_temp.expect_eq(has_table_privilege('gps_reports', 'app.geo_areas', 'SELECT')::text, 'false', 'gps_reports зөвхөн функцээр');
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_eq((SELECT string_agg(coalesce(a, '-'), '|') FROM app.report_addresses(ARRAY[47.9, 39.9, 47.95], ARRAY[106.9, 116.4, 106.9]) a),
  'СБД, 8-р хороо, Бага тойруу|-|СБД', 'тайлан: дарааллаараа, хаяггүй нь NULL');
RESET ROLE;
ROLLBACK;
