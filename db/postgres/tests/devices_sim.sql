-- devices.sim_iccid, sim_operator (20261217000100): хэлбэр, идэвхтэй SIM бүх tenant даяар давтагдашгүй,
-- салгасны дараа дахин ашиглана. gps_app role-оор, бодит RLS-ийн эсрэг. Нэг transaction, төгсгөлд ROLLBACK.
-- Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('a4000000-0000-7000-8000-000000000001', 'SIM A', 10),
  ('b4000000-0000-7000-8000-000000000001', 'SIM B', 10);
INSERT INTO units (id, tenant_id, name) VALUES
  ('a4000000-0000-7000-8000-000000000101', 'a4000000-0000-7000-8000-000000000001', 'нэг'),
  ('a4000000-0000-7000-8000-000000000102', 'a4000000-0000-7000-8000-000000000001', 'хоёр'),
  ('b4000000-0000-7000-8000-000000000101', 'b4000000-0000-7000-8000-000000000001', 'B машин');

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
CREATE FUNCTION pg_temp.expect_ok(sql text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
  RAISE NOTICE 'ok   %', label;
END $$;

SELECT set_config('app.tenant_id', 'a4000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_ok($$INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, sim_iccid, sim_operator)
  VALUES ('a4000000-0000-7000-8000-000000000001', 'a4000000-0000-7000-8000-000000000101', '864000000000001', 'teltonika',
          '8997601234567890123', 'Mobicom')$$, 'ICCID 19 орон + оператор');
SELECT pg_temp.expect_ok($$INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, sim_iccid)
  VALUES ('a4000000-0000-7000-8000-000000000001', 'a4000000-0000-7000-8000-000000000102', '864000000000002', 'gt06',
          '89976012345678901234F')$$, 'ICCID 20 орон + F');
SELECT pg_temp.expect_error($$UPDATE devices SET sim_iccid = '1234567890123456789'
  WHERE device_identifier = '864000000000002'$$, '23514', 'ICCID 89-өөр эхлэхгүй');
SELECT pg_temp.expect_error($$UPDATE devices SET sim_iccid = '89976012'
  WHERE device_identifier = '864000000000002'$$, '23514', 'ICCID богино');
SELECT pg_temp.expect_error($$UPDATE devices SET sim_operator = ''
  WHERE device_identifier = '864000000000002'$$, '23514', 'оператор хоосон');

-- Өөр tenant: ижил идэвхтэй ICCID → unique (RLS-ээс харагдахгүй ч).
RESET ROLE;
SELECT set_config('app.tenant_id', 'b4000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, sim_iccid)
  VALUES ('b4000000-0000-7000-8000-000000000001', 'b4000000-0000-7000-8000-000000000101', '864000000000003', 'gt06',
          '8997601234567890123')$$, '23505', 'идэвхтэй ICCID өөр tenant-д давхардахгүй');

-- Салгасны дараа ICCID чөлөөлөгдөнө.
RESET ROLE;
SELECT set_config('app.tenant_id', 'a4000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_ok($$UPDATE devices SET removed_at = now() WHERE device_identifier = '864000000000001'$$,
  'салгах');
RESET ROLE;
SELECT set_config('app.tenant_id', 'b4000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_ok($$INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, sim_iccid)
  VALUES ('b4000000-0000-7000-8000-000000000001', 'b4000000-0000-7000-8000-000000000101', '864000000000003', 'gt06',
          '8997601234567890123')$$, 'салгасан SIM-ийг дахин ашиглана');

ROLLBACK;
