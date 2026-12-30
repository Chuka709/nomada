-- tenant_flags, app.feature_flags (20270228000100): асаах эрх, тусгаарлалт, аудит.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('5e000000-0000-7000-8000-000000000001', 'Туршилт A', 1), ('5e000000-0000-7000-8000-000000000002', 'Туршилт B', 1);
INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('5e000000-0000-7000-8000-000000000031', 'fl-s', 's@staff.test', 'Дэмжлэг', 'support'),
  ('5e000000-0000-7000-8000-000000000032', 'fl-f', 'f@staff.test', 'Санхүү', 'finance');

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
CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
CREATE FUNCTION pg_temp.set(p_tenant uuid, p_on boolean) RETURNS text LANGUAGE sql AS $$
  SELECT platform.set_flag('5e000000-0000-7000-8000-000000000031', 'test_flag', 'Тест', p_tenant, p_on, 'туршилт')::text
$$;

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT * FROM platform.flags('5e000000-0000-7000-8000-000000000032')$$, '42501', 'санхүү харахгүй');
SELECT pg_temp.expect_error($$SELECT platform.set_flag('5e000000-0000-7000-8000-000000000032', 'test_flag', 'Т', NULL, true, 'шалтгаан')$$, '42501', 'санхүү асаахгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.set(gen_random_uuid(), true)$$, 'P0002', 'байхгүй байгууллага');
SELECT pg_temp.expect_error($$SELECT platform.set_flag('5e000000-0000-7000-8000-000000000031', 'Bad Key', 'Т', NULL, true, 'шалтгаан')$$, '23514', 'түлхүүрийн хэлбэр');
SELECT pg_temp.expect_eq(pg_temp.set('5e000000-0000-7000-8000-000000000001', true), 'true', 'А-д асаана');
SELECT pg_temp.expect_eq(pg_temp.set('5e000000-0000-7000-8000-000000000001', true), 'false', 'давтахад өөрчлөлтгүй');
SELECT pg_temp.expect_eq((SELECT everyone || '|' || (tenants -> 0 ->> 'name') FROM platform.flags('5e000000-0000-7000-8000-000000000031') WHERE key = 'test_flag'),
  'false|Туршилт A', 'жагсаалт');
SELECT pg_temp.expect_error($$SELECT 1 FROM tenant_flags$$, '42501', 'хүснэгтийг шууд уншихгүй');
RESET ROLE;

SELECT set_config('app.tenant_id', '5e000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM tenant_flags WHERE flag = 'test_flag'), '1', 'А өөрийнхөө');
SELECT pg_temp.expect_error($$INSERT INTO tenant_flags (tenant_id, flag, enabled_by) VALUES ('5e000000-0000-7000-8000-000000000001', 'x1', gen_random_uuid())$$,
  '42501', 'харилцагч өөрөө асаахгүй');
SELECT pg_temp.expect_error($$SELECT updated_by FROM app.feature_flags$$, '42501', 'ажилтан хэн болох нь харагдахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', '5e000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM tenant_flags WHERE flag = 'test_flag'), '0', 'Б-д харагдахгүй');
RESET ROLE;

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq(pg_temp.set(NULL, true), 'true', 'бүгдэд нээнэ');
SELECT pg_temp.expect_eq(pg_temp.set(NULL, true), 'false', 'дахин нээхэд өөрчлөлтгүй');
SELECT pg_temp.expect_eq(pg_temp.set(NULL, false), 'true', 'бүгдээс буцаана');
SELECT pg_temp.expect_eq((SELECT everyone || '|' || jsonb_array_length(tenants) FROM platform.flags('5e000000-0000-7000-8000-000000000031') WHERE key = 'test_flag'),
  'false|1', 'байгууллагад асаасан нь үлдэнэ');
SELECT pg_temp.expect_eq(pg_temp.set('5e000000-0000-7000-8000-000000000001', false), 'true', 'А-д унтраана');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(action || ':' || (tenant_id IS NOT NULL), ',' ORDER BY id) FROM platform.audit_log WHERE object_type = 'flag' AND object_id = 'test_flag'),
  'flag.enable:true,flag.enable:false,flag.disable:false,flag.disable:true', 'өөрчлөлт бүр аудиттай, давталт орохгүй');
ROLLBACK;
