-- platform schema (20261220000100, ADR-0016): ажилтан, аудит, role-уудын эрхийн хязгаар.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO platform.staff (id, idp_subject, email, display_name, role, status) VALUES
  ('c7000000-0000-7000-8000-000000000001', 'staff-sub-active', 'support@staff.test', 'Дэмжлэг', 'support', 'active'),
  ('c7000000-0000-7000-8000-000000000002', 'staff-sub-off', 'off@staff.test', 'Идэвхгүй', 'super_admin', 'disabled');

CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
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

-- Харилцагчийн апп platform-д огт хүрэхгүй.
SELECT set_config('app.tenant_id', 'a6000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$SELECT * FROM platform.staff$$, '42501', 'gps_app: staff уншихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.staff_by_subject('staff-sub-active')$$, '42501',
                            'gps_app: staff_by_subject дуудахгүй');
RESET ROLE;

-- Админ API-ийн role: зөвхөн зөвшөөрөгдсөн функц.
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq((SELECT email || '|' || role FROM platform.staff_by_subject('staff-sub-active')),
                         'support@staff.test|support', 'идэвхтэй ажилтан олдоно');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.staff_by_subject('staff-sub-off')), '0',
                         'идэвхгүй ажилтан олдохгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.staff_by_subject('нэгч')), '0',
                         'үл мэдэгдэх sub олдохгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.staff$$, '42501', 'gps_platform: staff шууд уншихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.audit_log$$, '42501', 'gps_platform: аудит уншихгүй');
SELECT pg_temp.expect_error($$SELECT platform.audit('c7000000-0000-7000-8000-000000000001', 'x', NULL, NULL, NULL,
                               NULL, NULL, NULL)$$, '42501', 'gps_platform: аудитыг шууд бичихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM units$$, '42501', 'gps_platform: tenant хүснэгт уншихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM devices$$, '42501', 'gps_platform: devices уншихгүй');
RESET ROLE;

SELECT pg_temp.expect_eq(
  (SELECT count(*)::text FROM pg_class c, aclexplode(c.relacl) x
    WHERE x.grantee = 'gps_platform'::regrole AND c.relkind IN ('r', 'p', 'v', 'm', 'f')),
  '0', 'gps_platform-д ямар ч хүснэгтийн grant алга');
SELECT pg_temp.expect_eq((SELECT rolbypassrls::text FROM pg_roles WHERE rolname = 'gps_platform'), 'false',
                         'gps_platform BYPASSRLS-гүй');

-- registered_identifiers (20261220000200): идэвхтэй суурилуулалттай танигч л, бүх tenant даяар.
INSERT INTO tenants (id, name, unit_limit) VALUES
  ('c7000000-0000-7000-8000-0000000000a1', 'Plat A', 10),
  ('c7000000-0000-7000-8000-0000000000b1', 'Plat B', 10);
INSERT INTO units (id, tenant_id, name) VALUES
  ('c7000000-0000-7000-8000-0000000001a1', 'c7000000-0000-7000-8000-0000000000a1', 'A'),
  ('c7000000-0000-7000-8000-0000000001b1', 'c7000000-0000-7000-8000-0000000000b1', 'B');
INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol, installed_at, removed_at) VALUES
  ('c7000000-0000-7000-8000-0000000000a1', 'c7000000-0000-7000-8000-0000000001a1', '867000000000001', 'teltonika',
   now() - interval '2 days', NULL),
  ('c7000000-0000-7000-8000-0000000000b1', 'c7000000-0000-7000-8000-0000000001b1', '867000000000002', 'gt06',
   now() - interval '2 days', NULL),
  ('c7000000-0000-7000-8000-0000000000b1', 'c7000000-0000-7000-8000-0000000001b1', '867000000000003', 'gt06',
   now() - interval '3 days', now() - interval '2 days');
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq(
  (SELECT string_agg(x, ',' ORDER BY x) FROM platform.registered_identifiers(
     ARRAY['867000000000001', '867000000000002', '867000000000003', '867000000000009']) AS r(x)),
  '867000000000001,867000000000002', 'бүртгэлтэй танигч (2 tenant), салгасан ба мэдэгдэхгүйг хасна');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM platform.registered_identifiers('{}')), '0', 'хоосон оролт');
SELECT pg_temp.expect_error($$SELECT * FROM platform.registered_identifiers(
    (SELECT array_agg(g::text) FROM generate_series(1, 1001) g))$$, '22023', '1000-аас олон танигч');
SELECT pg_temp.expect_error($$SELECT device_identifier FROM devices$$, '42501', 'gps_platform: devices шууд уншихгүй');
RESET ROLE;
SET LOCAL ROLE gps_platform_owner;
SELECT pg_temp.expect_error($$SELECT unit_id FROM devices$$, '42501', 'эзэн: devices-ийн бусад багана уншихгүй');
RESET ROLE;

-- Аудит: эзний функцээр нэмэгдэнэ, өөрчлөгдөхгүй (эзэнд ч).
SELECT pg_temp.expect_eq(
  (SELECT (platform.audit('c7000000-0000-7000-8000-000000000001', 'unknown_device.assign',
                          'a6000000-0000-7000-8000-000000000001', 'device', '866000000000001', 'шалтгаан',
                          NULL, '{"unit": 1}') > 0)::text), 'true', 'аудит нэмэгдэнэ');
SELECT pg_temp.expect_error($$UPDATE platform.audit_log SET reason = 'x'$$, '42501', 'аудитыг засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM platform.audit_log$$, '42501', 'аудитыг устгахгүй');
SELECT pg_temp.expect_error($$TRUNCATE platform.audit_log$$, '42501', 'аудитыг TRUNCATE хийхгүй');
SELECT pg_temp.expect_error($$SELECT platform.audit('c7000000-0000-7000-8000-000000000001', 'Bad Action', NULL,
                               NULL, NULL, NULL, NULL, NULL)$$, '23514', 'үйлдлийн нэр шалгагдана');

ROLLBACK;
