-- places (20261224000100): хэлбэрийн шалгалт, tenant тусгаарлалт. gps_app role-оор, бодит RLS-ийн эсрэг.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'Цэг A', 10), ('b7000000-0000-7000-8000-000000000001', 'Цэг B', 10);
INSERT INTO places (tenant_id, external_id, name, location) VALUES
  ('b7000000-0000-7000-8000-000000000001', 'K-1', 'B цэг', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326));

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

SELECT set_config('app.tenant_id', 'a7000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM places), 'A, B-ийн цэгийг харахгүй');
SELECT pg_temp.expect_ok($$INSERT INTO places (tenant_id, external_id, name, location) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'K-1', 'A цэг', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326))$$,
  'ижил external_id өөр tenant-д');
SELECT pg_temp.expect_true((SELECT radius_m = 100 FROM places), 'радиусын анхдагч 100 м');
SELECT pg_temp.expect_error($$INSERT INTO places (tenant_id, external_id, name, location) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'K-1', 'x', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326))$$,
  '23505', 'external_id давхардсан');
SELECT pg_temp.expect_error($$INSERT INTO places (tenant_id, name, location) VALUES
  ('b7000000-0000-7000-8000-000000000001', 'x', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326))$$,
  '42501', 'A, B-ийн нэрээр бичихгүй');
SELECT pg_temp.expect_error($$UPDATE places SET radius_m = 0$$, '23514', 'радиус 0');
SELECT pg_temp.expect_error($$UPDATE places SET name = ''$$, '23514', 'нэр хоосон');
SELECT pg_temp.expect_error($$UPDATE places SET color = 'red'$$, '23514', 'өнгө');
SELECT pg_temp.expect_error($$UPDATE places SET location = ST_SetSRID(ST_MakePoint(47.9, 106.9), 4326)$$,
  '23514', 'өргөрөг, уртраг солигдсон');

ROLLBACK;
\echo 'places: бүх шалгалт давлаа'
