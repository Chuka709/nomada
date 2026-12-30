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
SELECT pg_temp.expect_error($$SELECT updated_at FROM devices$$, '42501', 'эзэн: devices-ийн бусад багана уншихгүй');
SELECT pg_temp.expect_error($$UPDATE units SET updated_at = now()$$, '42501', 'эзэн: units-ийг өөрчлөхгүй (зөвхөн түгжинэ)');
SELECT pg_temp.expect_error($$INSERT INTO outbox (tenant_id, topic, message_key, payload)
    VALUES ('c7000000-0000-7000-8000-0000000000a1', 'unit.groups', 'x', NULL)$$, '42501',
    'эзэн: outbox-д зөвхөн device.registry');
RESET ROLE;

-- assign_device (20261220000300): танигдаагүй төхөөрөмжийг оноох.
INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('c7000000-0000-7000-8000-000000000003', 'staff-sub-installer', 'inst@staff.test', 'Суурилуулагч', 'installer');
INSERT INTO units (id, tenant_id, name) VALUES
  ('c7000000-0000-7000-8000-0000000002a1', 'c7000000-0000-7000-8000-0000000000a1', 'A2 хоосон'),
  ('c7000000-0000-7000-8000-0000000003a1', 'c7000000-0000-7000-8000-0000000000a1', 'A3 хоосон');
CREATE FUNCTION pg_temp.assign(p_staff text, p_unit text, p_identifier text, p_protocol text, p_model text,
                               p_reason text DEFAULT 'харилцагчийн хүсэлт',
                               p_tenant text DEFAULT 'c7000000-0000-7000-8000-0000000000a1')
  RETURNS uuid LANGUAGE sql AS $$
  SELECT platform.assign_device(('c7000000-0000-7000-8000-00000000000' || p_staff)::uuid, p_tenant::uuid,
                                ('c7000000-0000-7000-8000-000000000' || p_unit)::uuid, p_identifier, p_protocol,
                                p_model, p_reason)
$$;
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq((pg_temp.assign('1', '2a1', '867000000000010', '', 'teltonika-fmb920') IS NOT NULL)::text,
                         'true', 'support ононо (протокол загвараас)');
SELECT pg_temp.expect_error($$SELECT pg_temp.assign('3', '3a1', '867000000000011', 'gt06', NULL)$$, '42501',
                            'installer оноохгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.assign('2', '3a1', '867000000000011', 'gt06', NULL)$$, '42501',
                            'идэвхгүй ажилтан оноохгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.assign('1', '1b1', '867000000000011', 'gt06', NULL)$$, 'P0002',
                            'өөр tenant-ийн машин олдохгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.assign('1', '3a1', '867000000000002', 'gt06', NULL)$$, '23505',
                            'өөр tenant-д идэвхтэй танигч');
SELECT pg_temp.expect_error($$SELECT pg_temp.assign('1', '2a1', '867000000000011', 'gt06', NULL)$$, '23505',
                            'машинд идэвхтэй төхөөрөмж бий');
SELECT pg_temp.expect_error($$SELECT pg_temp.assign('1', '3a1', '867000000000011', 'gt06', 'teltonika-fmb920')$$,
                            '22023', 'загварын протокол зөрнө');
SELECT pg_temp.expect_error($$SELECT pg_temp.assign('1', '3a1', '867000000000011', '', NULL)$$, '22023',
                            'протокол ч загвар ч алга');
SELECT pg_temp.expect_error($$SELECT pg_temp.assign('1', '3a1', '867000000000011', 'gt06', NULL, ' x ')$$, '22023',
                            'шалтгаан богино');
SELECT pg_temp.expect_error($$INSERT INTO devices (tenant_id, unit_id, device_identifier, protocol)
    VALUES ('c7000000-0000-7000-8000-0000000000a1', 'c7000000-0000-7000-8000-0000000003a1', '867000000000012', 'gt06')$$,
    '42501', 'gps_platform devices-д шууд бичихгүй');
RESET ROLE;
SELECT pg_temp.expect_eq(
  (SELECT protocol || '|' || model_id || '|' || unit_id::text FROM devices WHERE device_identifier = '867000000000010'),
  'teltonika|teltonika-fmb920|c7000000-0000-7000-8000-0000000002a1', 'оноосон мөр');
SELECT pg_temp.expect_eq(
  (SELECT count(*)::text FROM outbox WHERE topic = 'device.registry' AND message_key = '867000000000010'
                                      AND payload IS NOT NULL), '1', 'gateway-ийн бүртгэлд outbox');
SELECT pg_temp.expect_eq(
  (SELECT action || '|' || tenant_id::text || '|' || reason || '|' || (after ->> 'protocol') FROM platform.audit_log
    WHERE object_id = '867000000000010'),
  'unknown_device.assign|c7000000-0000-7000-8000-0000000000a1|харилцагчийн хүсэлт|teltonika', 'аудитын мөр');

-- record_dlq_read (20261220000400): түүхий байт уншсаныг аудитад.
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq(
  (platform.record_dlq_read('c7000000-0000-7000-8000-000000000001', '867000000000010', '{"reason":"parse_error"}',
                            ARRAY['c7000000-0000-7000-8000-0000000000a1']::uuid[]) > 0)::text,
  'true', 'support DLQ унших аудит бичнэ');
SELECT pg_temp.expect_error($$SELECT platform.record_dlq_read('c7000000-0000-7000-8000-000000000003',
    '867000000000010', '{}', '{}')$$, '42501', 'installer DLQ уншихгүй');
SELECT pg_temp.expect_error($$SELECT platform.record_dlq_read('c7000000-0000-7000-8000-000000000001',
    'bad id!', '{}', '{}')$$, '22023', 'буруу танигч');
RESET ROLE;
SELECT pg_temp.expect_eq(
  (SELECT action || '|' || tenant_id::text || '|' || (after -> 'filter' ->> 'reason') FROM platform.audit_log
    WHERE action = 'dlq.read' AND object_id = '867000000000010'),
  'dlq.read|c7000000-0000-7000-8000-0000000000a1|parse_error', 'DLQ аудитын мөр (нэг tenant)');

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
