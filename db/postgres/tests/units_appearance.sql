-- units.icon, color, ignition_sensor (20261222000100): хэлбэрийн шалгалт, анхдагч утга. gps_app role-оор,
-- бодит RLS-ийн эсрэг. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES ('a5000000-0000-7000-8000-000000000001', 'Харагдах A', 10);
INSERT INTO units (id, tenant_id, name) VALUES
  ('a5000000-0000-7000-8000-000000000101', 'a5000000-0000-7000-8000-000000000001', 'нэг');

CREATE FUNCTION pg_temp.expect_error(sql text, sqlstate_expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RAISE EXCEPTION 'FAIL %: алдаа гарах ёстой байсан (%)', label, sqlstate_expected;
EXCEPTION WHEN OTHERS THEN
  IF SQLSTATE = 'P0001' OR SQLSTATE <> sqlstate_expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн % , гарсан % (%)', label, sqlstate_expected, SQLSTATE, SQLERRM;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.expect_true(ok boolean, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FAIL %', label;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.expect_ok(sql text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RAISE NOTICE 'ok   %', label;
END $$;

SELECT set_config('app.tenant_id', 'a5000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

SELECT pg_temp.expect_true(
  (SELECT ignition_sensor = 'connected' AND icon IS NULL AND color IS NULL
     FROM units WHERE id = 'a5000000-0000-7000-8000-000000000101'),
  'анхдагч: connected, icon/color NULL');

SELECT pg_temp.expect_ok($$UPDATE units SET icon = 'crane-truck', color = 'yellow', ignition_sensor = 'none'
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, 'icon, өнгө, асаалтгүй');
SELECT pg_temp.expect_error($$UPDATE units SET icon = 'Crane Truck' WHERE id = 'a5000000-0000-7000-8000-000000000101'$$,
  '23514', 'icon том үсэг/зай');
SELECT pg_temp.expect_error($$UPDATE units SET icon = repeat('a', 33) WHERE id = 'a5000000-0000-7000-8000-000000000101'$$,
  '23514', 'icon урт');
SELECT pg_temp.expect_error($$UPDATE units SET color = 'lime' WHERE id = 'a5000000-0000-7000-8000-000000000101'$$,
  '23514', 'үл мэдэгдэх өнгө');
SELECT pg_temp.expect_error($$UPDATE units SET ignition_sensor = 'maybe'
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, '23514', 'ignition_sensor буруу');
SELECT pg_temp.expect_error($$UPDATE units SET ignition_sensor = NULL
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, '23502', 'ignition_sensor NULL биш');
SELECT pg_temp.expect_ok($$UPDATE units SET icon = NULL, color = NULL
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, 'icon/өнгийг арилгах');

-- Шошго (20270310000100).
SELECT pg_temp.expect_true((SELECT tags = '{}' FROM units WHERE id = 'a5000000-0000-7000-8000-000000000101'), 'шошго анхдагч хоосон');
SELECT pg_temp.expect_ok($$UPDATE units SET tags = '{Хөргүүртэй,Түрээсийн}'
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, 'шошго');
SELECT pg_temp.expect_error($$UPDATE units SET tags = array_fill('x'::text, ARRAY[11])
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, '23514', '11 шошго');
SELECT pg_temp.expect_error($$UPDATE units SET tags = ARRAY[NULL::text]
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, '23514', 'NULL шошго');

-- Аялал, зогсолтын босго (20270126000100).
SELECT pg_temp.expect_true(
  (SELECT stop_min_minutes = 5 AND stop_speed_kmh = 3 FROM units WHERE id = 'a5000000-0000-7000-8000-000000000101'),
  'анхдагч босго: 5 мин, 3 км/ц');
SELECT pg_temp.expect_ok($$UPDATE units SET stop_min_minutes = 120, stop_speed_kmh = 10
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, 'босгын дээд хязгаар');
SELECT pg_temp.expect_error($$UPDATE units SET stop_min_minutes = 0
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, '23514', 'зогсолт 0 мин');
SELECT pg_temp.expect_error($$UPDATE units SET stop_speed_kmh = 11
  WHERE id = 'a5000000-0000-7000-8000-000000000101'$$, '23514', 'хөдөлгөөнгүй хурд 11');

ROLLBACK;
