-- units.make, model, year, fuel_type, capacity_kg (20261223000100): хэлбэрийн шалгалт, анхдагч утга. gps_app role-оор,
-- бодит RLS-ийн эсрэг. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES ('a6000000-0000-7000-8000-000000000001', 'Харагдах A', 10);
INSERT INTO units (id, tenant_id, name) VALUES
  ('a6000000-0000-7000-8000-000000000101', 'a6000000-0000-7000-8000-000000000001', 'нэг');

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

SELECT set_config('app.tenant_id', 'a6000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

SELECT pg_temp.expect_true(
  (SELECT make IS NULL AND model IS NULL AND year IS NULL AND fuel_type IS NULL AND capacity_kg IS NULL
     FROM units WHERE id = 'a6000000-0000-7000-8000-000000000101'),
  'анхдагч: бүгд NULL');

SELECT pg_temp.expect_ok($$UPDATE units SET make = 'Toyota', model = 'Land Cruiser 200', year = 2018,
  fuel_type = 'diesel', capacity_kg = 750 WHERE id = 'a6000000-0000-7000-8000-000000000101'$$, 'бүх талбар');
SELECT pg_temp.expect_error($$UPDATE units SET make = '' WHERE id = 'a6000000-0000-7000-8000-000000000101'$$,
  '23514', 'марк хоосон');
SELECT pg_temp.expect_error($$UPDATE units SET model = repeat('a', 65)
  WHERE id = 'a6000000-0000-7000-8000-000000000101'$$, '23514', 'загвар урт');
SELECT pg_temp.expect_error($$UPDATE units SET year = 1949 WHERE id = 'a6000000-0000-7000-8000-000000000101'$$,
  '23514', 'он хэт эрт');
SELECT pg_temp.expect_error($$UPDATE units SET year = 2101 WHERE id = 'a6000000-0000-7000-8000-000000000101'$$,
  '23514', 'он хэт хожуу');
SELECT pg_temp.expect_error($$UPDATE units SET fuel_type = 'coal' WHERE id = 'a6000000-0000-7000-8000-000000000101'$$,
  '23514', 'үл мэдэгдэх түлш');
SELECT pg_temp.expect_error($$UPDATE units SET capacity_kg = -1 WHERE id = 'a6000000-0000-7000-8000-000000000101'$$,
  '23514', 'даац сөрөг');
SELECT pg_temp.expect_ok($$UPDATE units SET make = NULL, model = NULL, year = NULL, fuel_type = NULL, capacity_kg = NULL
  WHERE id = 'a6000000-0000-7000-8000-000000000101'$$, 'арилгах');

ROLLBACK;
