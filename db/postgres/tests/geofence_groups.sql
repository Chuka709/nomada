-- geofence_groups (20261225000100): нэрийн давхардал, гишүүнчлэл, tenant тусгаарлалт. gps_app role-оор.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a8000000-0000-7000-8000-000000000001', 'Бүлэг A', 10), ('b8000000-0000-7000-8000-000000000001', 'Бүлэг B', 10);
INSERT INTO geofences (id, tenant_id, name, kind, geometry, radius_m) VALUES
  ('a8000000-0000-7000-8000-0000000000f1', 'a8000000-0000-7000-8000-000000000001', 'A', 'circle',
   ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 100),
  ('b8000000-0000-7000-8000-0000000000f1', 'b8000000-0000-7000-8000-000000000001', 'B', 'circle',
   ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 100);
INSERT INTO geofence_groups (id, tenant_id, name) VALUES
  ('b8000000-0000-7000-8000-0000000000a1', 'b8000000-0000-7000-8000-000000000001', 'Агуулах');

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

SELECT set_config('app.tenant_id', 'a8000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM geofence_groups), 'A, B-ийн бүлгийг харахгүй');
SELECT pg_temp.expect_ok($$INSERT INTO geofence_groups (id, tenant_id, name) VALUES
  ('a8000000-0000-7000-8000-0000000000a1', 'a8000000-0000-7000-8000-000000000001', 'Агуулах')$$,
  'ижил нэр өөр tenant-д');
SELECT pg_temp.expect_error($$INSERT INTO geofence_groups (tenant_id, name) VALUES
  ('a8000000-0000-7000-8000-000000000001', 'АГУУЛАХ')$$, '23505', 'нэр том/жижиг үсгээр давхардсан');
SELECT pg_temp.expect_error($$INSERT INTO geofence_groups (tenant_id, name) VALUES
  ('b8000000-0000-7000-8000-000000000001', 'x')$$, '42501', 'A, B-ийн нэрээр бичихгүй');
SELECT pg_temp.expect_ok($$INSERT INTO geofence_group_members VALUES ('a8000000-0000-7000-8000-000000000001',
  'a8000000-0000-7000-8000-0000000000a1', 'a8000000-0000-7000-8000-0000000000f1')$$, 'гишүүн нэмэх');
SELECT pg_temp.expect_error($$INSERT INTO geofence_group_members VALUES ('a8000000-0000-7000-8000-000000000001',
  'a8000000-0000-7000-8000-0000000000a1', 'b8000000-0000-7000-8000-0000000000f1')$$, '23503', 'B-ийн геозон A-ийн бүлэгт орохгүй');
SELECT pg_temp.expect_error($$INSERT INTO geofence_group_members VALUES ('a8000000-0000-7000-8000-000000000001',
  'b8000000-0000-7000-8000-0000000000a1', 'a8000000-0000-7000-8000-0000000000f1')$$, '23503', 'A-ийн геозон B-ийн бүлэгт орохгүй');
SELECT pg_temp.expect_ok($$DELETE FROM geofence_groups$$, 'бүлэг устгах');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM geofence_group_members) AND (SELECT count(*) = 1 FROM geofences),
  'бүлэг устахад гишүүнчлэл арилж, геозон үлдэнэ');

ROLLBACK;
\echo 'geofence_groups: бүх шалгалт давлаа'
