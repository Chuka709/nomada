-- Tenant-ийн удирдлага (20261221000100): unit_limit trigger, platform.list/create/update_tenant.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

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

INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('c8000000-0000-7000-8000-000000000001', 'ta-super', 'super@ta.test', 'Супер', 'super_admin'),
  ('c8000000-0000-7000-8000-000000000002', 'ta-finance', 'fin@ta.test', 'Санхүү', 'finance'),
  ('c8000000-0000-7000-8000-000000000003', 'ta-support', 'sup@ta.test', 'Дэмжлэг', 'support'),
  ('c8000000-0000-7000-8000-000000000004', 'ta-installer', 'inst@ta.test', 'Суурилуулагч', 'installer');
INSERT INTO tenants (id, name, unit_limit) VALUES ('c8000000-0000-7000-8000-0000000000a1', 'TA лимит 2', 2);

-- unit_limit: апп (gps_app, RLS) 2 хүртэл үүсгэнэ, 3 дахь нь 23514.
SELECT set_config('app.tenant_id', 'c8000000-0000-7000-8000-0000000000a1', true);
SET LOCAL ROLE gps_app;
INSERT INTO units (id, tenant_id, name) VALUES
  ('c8000000-0000-7000-8000-0000000001a1', 'c8000000-0000-7000-8000-0000000000a1', 'U1'),
  ('c8000000-0000-7000-8000-0000000002a1', 'c8000000-0000-7000-8000-0000000000a1', 'U2');
SELECT pg_temp.expect_error($$INSERT INTO units (tenant_id, name)
    VALUES ('c8000000-0000-7000-8000-0000000000a1', 'U3')$$, '23514', 'лимит хүрсэн → шинэ unit хориг');
UPDATE units SET status = 'deleted', deleted_at = now() WHERE id = 'c8000000-0000-7000-8000-0000000002a1';
INSERT INTO units (id, tenant_id, name) VALUES
  ('c8000000-0000-7000-8000-0000000003a1', 'c8000000-0000-7000-8000-0000000000a1', 'U3');
SELECT pg_temp.expect_eq('ok', 'ok', 'устгасан unit тоологдохгүй');
SELECT pg_temp.expect_error($$UPDATE units SET status = 'active', deleted_at = NULL
    WHERE id = 'c8000000-0000-7000-8000-0000000002a1'$$, '23514', 'сагснаас сэргээхэд лимит шалгана');
UPDATE units SET status = 'suspended' WHERE id = 'c8000000-0000-7000-8000-0000000001a1';
SELECT pg_temp.expect_eq('ok', 'ok', 'идэвхтэй ↔ түр зогсоосон лимитэд нөлөөгүй');
RESET ROLE;

-- Админ функцууд.
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq(
  (SELECT units || '|' || unit_limit || '|' || status FROM platform.list_tenants('c8000000-0000-7000-8000-000000000003')
    WHERE id = 'c8000000-0000-7000-8000-0000000000a1'), '2|2|active', 'support жагсаалт (тоо)');
SELECT pg_temp.expect_error($$SELECT * FROM platform.list_tenants('c8000000-0000-7000-8000-000000000004')$$,
                            '42501', 'installer жагсаахгүй');
SELECT pg_temp.expect_error($$SELECT platform.create_tenant('c8000000-0000-7000-8000-000000000002', 'X', 5, NULL,
                              '{}', 'гэрээ #1')$$, '42501', 'finance үүсгэхгүй');
SELECT pg_temp.expect_error($$SELECT platform.create_tenant('c8000000-0000-7000-8000-000000000001', 'X', 5,
                              'Mars/Base', '{}', 'гэрээ #1')$$, '22023', 'буруу цагийн бүс');
SELECT pg_temp.expect_error($$SELECT platform.create_tenant('c8000000-0000-7000-8000-000000000001', 'X', -1, NULL,
                              '{}', 'гэрээ #1')$$, '23514', 'сөрөг лимит');
SELECT pg_temp.expect_eq(
  (SELECT (platform.create_tenant('c8000000-0000-7000-8000-000000000001', '  TA шинэ  ', 50, NULL, '{}', 'гэрээ #1')
           IS NOT NULL)::text), 'true', 'super_admin үүсгэнэ');
SELECT pg_temp.expect_error($$SELECT platform.update_tenant('c8000000-0000-7000-8000-000000000003',
    'c8000000-0000-7000-8000-0000000000a1', NULL, 10, NULL, 'нэмэх')$$, '42501', 'support засахгүй');
SELECT pg_temp.expect_error($$SELECT platform.update_tenant('c8000000-0000-7000-8000-000000000002',
    'c8000000-0000-7000-8000-0000000000a1', NULL, NULL, 'closed', 'хаах')$$, '23514', 'буруу төлөв');
SELECT pg_temp.expect_error($$SELECT platform.update_tenant('c8000000-0000-7000-8000-000000000002',
    'c8000000-0000-7000-8000-0000000000ff', NULL, 3, NULL, 'нэмэх')$$, 'P0002', 'байхгүй харилцагч');
SELECT platform.update_tenant('c8000000-0000-7000-8000-000000000002', 'c8000000-0000-7000-8000-0000000000a1',
                              NULL, 3, 'soft_blocked', 'төлбөр хоцорсон');
SELECT platform.update_tenant('c8000000-0000-7000-8000-000000000002', 'c8000000-0000-7000-8000-0000000000a1',
                              NULL, 3, 'soft_blocked', 'давтсан — аудитгүй');
SELECT pg_temp.expect_error($$INSERT INTO tenants (name, unit_limit) VALUES ('x', 1)$$, '42501',
                            'gps_platform tenants-д шууд бичихгүй');
RESET ROLE;
SELECT pg_temp.expect_eq(
  (SELECT unit_limit || '|' || status FROM tenants WHERE id = 'c8000000-0000-7000-8000-0000000000a1'),
  '3|soft_blocked', 'finance лимит, төлөв өөрчилнө');
SELECT pg_temp.expect_eq(
  (SELECT string_agg(action || ':' || coalesce(before ->> 'status', '-') || '>' || (after ->> 'unit_limit'), ','
                     ORDER BY id)
     FROM platform.audit_log WHERE staff_id IN ('c8000000-0000-7000-8000-000000000001',
                                                'c8000000-0000-7000-8000-000000000002')),
  'tenant.create:->50,tenant.update:active>3', 'аудит (өөрчлөлтгүй давталт бичигдэхгүй)');
SELECT pg_temp.expect_eq(
  (SELECT name || '|' || timezone FROM tenants WHERE name = 'TA шинэ'), 'TA шинэ|Asia/Ulaanbaatar', 'нэр trim, анхдагч бүс');

-- Админ вэбийн дэлгэрэнгүй ба түүх (20270121000100): зөвхөн өөрийн байгууллагынх, installer уншихгүй.
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq(
  (SELECT units || '|' || jsonb_array_length(months) || '|' || (months -> 0 ->> 'units')
     FROM platform.get_tenant('c8000000-0000-7000-8000-000000000003', 'c8000000-0000-7000-8000-0000000000a1')),
  '2|1|2', 'дэлгэрэнгүй: машин, төлбөрийн сар (24 цагт устгасан нь тоологдохгүй)');
SELECT pg_temp.expect_eq(
  (SELECT string_agg(action || ':' || reason, ',')
     FROM platform.tenant_history('c8000000-0000-7000-8000-000000000003', 'c8000000-0000-7000-8000-0000000000a1', NULL, 20)),
  'tenant.update:төлбөр хоцорсон', 'түүх: өөр харилцагчийн үйлдэл орохгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.get_tenant('c8000000-0000-7000-8000-000000000004',
    'c8000000-0000-7000-8000-0000000000a1')$$, '42501', 'installer дэлгэрэнгүй үзэхгүй');
SELECT pg_temp.expect_error($$SELECT * FROM platform.tenant_history('c8000000-0000-7000-8000-000000000004',
    'c8000000-0000-7000-8000-0000000000a1', NULL, 20)$$, '42501', 'installer түүх үзэхгүй');
SELECT pg_temp.expect_error('SELECT 1 FROM platform.audit_log', '42501', 'gps_platform аудитыг шууд уншихгүй');
SELECT pg_temp.expect_error('SELECT 1 FROM public.billing_unit_months', '42501', 'gps_platform төлбөрийн сарыг шууд уншихгүй');
RESET ROLE;

-- Апп tenants-ийг өөрчлөхгүй (хуучин дүрэм хэвээр).
SELECT set_config('app.tenant_id', 'c8000000-0000-7000-8000-0000000000a1', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$UPDATE tenants SET unit_limit = 1000$$, '42501', 'gps_app лимит өөрчлөхгүй');
RESET ROLE;

ROLLBACK;
