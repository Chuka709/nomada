-- unit_photos (20270217000100): хязгаар, RLS, cascade. gps_app role-оор,
-- бодит RLS-ийн эсрэг. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES ('ab000000-0000-7000-8000-000000000001', 'Харагдах A', 10);
INSERT INTO units (id, tenant_id, name) VALUES ('ab000000-0000-7000-8000-000000000201', 'ab000000-0000-7000-8000-000000000001', 'машин');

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

SELECT set_config('app.tenant_id', 'ab000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_ok($$INSERT INTO unit_photos (tenant_id, unit_id, content_type, size_bytes) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-000000000201', 'image/jpeg', 100)$$, 'зураг');
SELECT pg_temp.expect_error($$INSERT INTO unit_photos (tenant_id, unit_id, content_type, size_bytes) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-000000000201', 'image/svg+xml', 100)$$,
  '23514', 'svg хориотой');
SELECT pg_temp.expect_error($$INSERT INTO unit_photos (tenant_id, unit_id, content_type, size_bytes) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-000000000201', 'image/png', 5242881)$$,
  '23514', '5 MB-аас том');
SELECT pg_temp.expect_error($$INSERT INTO unit_photos (tenant_id, unit_id, content_type, size_bytes) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000002ff', 'image/png', 1)$$,
  '23503', 'байхгүй машин');
SELECT pg_temp.expect_error($$INSERT INTO unit_photos (tenant_id, unit_id, content_type, size_bytes) VALUES
  ('ab000000-0000-7000-8000-000000000002', 'ab000000-0000-7000-8000-000000000201', 'image/png', 1)$$,
  '42501', 'өөр tenant-д бичих (RLS)');
SELECT pg_temp.expect_error($$UPDATE unit_photos SET size_bytes = 1$$, '42501', 'засахгүй');
RESET ROLE;
DELETE FROM units WHERE id = 'ab000000-0000-7000-8000-000000000201';
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM unit_photos), 'зургийн бүртгэл хамт устсан');

ROLLBACK;
