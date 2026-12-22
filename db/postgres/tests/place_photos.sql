-- place_photos (20261227000100): хязгаар, RLS, cascade. gps_app role-оор,
-- бодит RLS-ийн эсрэг. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES ('aa000000-0000-7000-8000-000000000001', 'Харагдах A', 10);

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

SELECT set_config('app.tenant_id', 'aa000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_ok($$INSERT INTO places (id, tenant_id, name, location) VALUES
  ('aa000000-0000-7000-8000-000000000201', 'aa000000-0000-7000-8000-000000000001', 'цэг',
   ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326))$$, 'цэг');
SELECT pg_temp.expect_ok($$INSERT INTO place_photos (tenant_id, place_id, content_type, size_bytes) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000201', 'image/jpeg', 100)$$, 'зураг');
SELECT pg_temp.expect_error($$INSERT INTO place_photos (tenant_id, place_id, content_type, size_bytes) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000201', 'image/svg+xml', 100)$$,
  '23514', 'svg хориотой');
SELECT pg_temp.expect_error($$INSERT INTO place_photos (tenant_id, place_id, content_type, size_bytes) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000201', 'image/png', 5242881)$$,
  '23514', '5 MB-аас том');
SELECT pg_temp.expect_error($$INSERT INTO place_photos (tenant_id, place_id, content_type, size_bytes) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-0000000002ff', 'image/png', 1)$$,
  '23503', 'байхгүй цэг');
SELECT pg_temp.expect_error($$INSERT INTO place_photos (tenant_id, place_id, content_type, size_bytes) VALUES
  ('aa000000-0000-7000-8000-000000000002', 'aa000000-0000-7000-8000-000000000201', 'image/png', 1)$$,
  '42501', 'өөр tenant-д бичих (RLS)');
SELECT pg_temp.expect_error($$UPDATE place_photos SET size_bytes = 1$$, '42501', 'засахгүй');
SELECT pg_temp.expect_ok($$DELETE FROM places WHERE name = 'цэг'$$, 'цэг устгах');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM place_photos), 'зургийн бүртгэл хамт устсан');

ROLLBACK;
