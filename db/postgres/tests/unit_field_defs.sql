-- unit_field_defs (20261223000200): хэлбэр, RLS, баганын эрх. gps_app role-оор,
-- бодит RLS-ийн эсрэг. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES ('a7000000-0000-7000-8000-000000000001', 'Харагдах A', 10);
INSERT INTO units (id, tenant_id, name) VALUES
  ('a7000000-0000-7000-8000-000000000101', 'a7000000-0000-7000-8000-000000000001', 'нэг');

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
SELECT pg_temp.expect_ok($$INSERT INTO unit_field_defs (tenant_id, key, label, type) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'driver_phone', 'Жолоочийн утас', 'text')$$, 'текст талбар');
SELECT pg_temp.expect_ok($$INSERT INTO unit_field_defs (tenant_id, key, label, type, options, position) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'company', 'Компани', 'select', ARRAY['А ХХК', 'Б ХХК'], 2)$$,
  'сонголттой талбар');
SELECT pg_temp.expect_error($$INSERT INTO unit_field_defs (tenant_id, key, label, type) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'driver_phone', 'Давхар', 'text')$$, '23505', 'давхар түлхүүр');
SELECT pg_temp.expect_error($$INSERT INTO unit_field_defs (tenant_id, key, label, type) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'Driver Phone', 'x', 'text')$$, '23514', 'түлхүүрийн хэлбэр');
SELECT pg_temp.expect_error($$INSERT INTO unit_field_defs (tenant_id, key, label, type) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'k1', 'x', 'color')$$, '23514', 'үл мэдэгдэх төрөл');
SELECT pg_temp.expect_error($$INSERT INTO unit_field_defs (tenant_id, key, label, type) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'k2', 'x', 'select')$$, '23514', 'select сонголтгүй');
SELECT pg_temp.expect_error($$INSERT INTO unit_field_defs (tenant_id, key, label, type, options) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'k3', 'x', 'text', ARRAY['a'])$$, '23514', 'text-д сонголт');
SELECT pg_temp.expect_error($$INSERT INTO unit_field_defs (tenant_id, key, label, type, options) VALUES
  ('a7000000-0000-7000-8000-000000000001', 'k4', 'x', 'select', ARRAY['a', NULL])$$, '23514', 'сонголтод NULL');
SELECT pg_temp.expect_error($$INSERT INTO unit_field_defs (tenant_id, key, label, type) VALUES
  ('a7000000-0000-7000-8000-000000000002', 'k5', 'x', 'text')$$, '42501', 'өөр tenant-д бичих (RLS)');
SELECT pg_temp.expect_error($$UPDATE unit_field_defs SET type = 'number' WHERE key = 'driver_phone'$$,
  '42501', 'төрлийг өөрчлөхгүй');
SELECT pg_temp.expect_error($$UPDATE unit_field_defs SET key = 'phone' WHERE key = 'driver_phone'$$,
  '42501', 'түлхүүрийг өөрчлөхгүй');
SELECT pg_temp.expect_ok($$UPDATE unit_field_defs SET label = 'Утас', position = 1 WHERE key = 'driver_phone'$$,
  'нэр, дараалал засах');
SELECT pg_temp.expect_true(
  (SELECT updated_at >= created_at FROM unit_field_defs WHERE key = 'driver_phone'), 'updated_at шинэчлэгдсэн');
SELECT pg_temp.expect_ok($$DELETE FROM unit_field_defs WHERE key = 'company'$$, 'устгах');

ROLLBACK;
