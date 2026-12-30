-- support_views (20270301000100): нэг удаагийн холбоос, хугацаа, эрх, тусгаарлалт, эзэнд харагдах бүртгэл.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('5f000000-0000-7000-8000-000000000001', 'Туршилт A', 1), ('5f000000-0000-7000-8000-000000000002', 'Туршилт B', 1);
INSERT INTO roles (id, tenant_id, builtin, name) VALUES ('5f000000-0000-7000-8000-000000000011', '5f000000-0000-7000-8000-000000000001', 'owner', 'Эзэн');
INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id, unit_access, status) VALUES
  ('5f000000-0000-7000-8000-000000000021', '5f000000-0000-7000-8000-000000000001', 'sv-u', 'u@a.test', 'Бат', '5f000000-0000-7000-8000-000000000011', 'all', 'active'),
  ('5f000000-0000-7000-8000-000000000022', '5f000000-0000-7000-8000-000000000001', 'sv-d', 'd@a.test', 'Хаагдсан', '5f000000-0000-7000-8000-000000000011', 'all', 'disabled');
INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('5f000000-0000-7000-8000-000000000031', 'sv-s', 's@staff.test', 'Дэмжлэг Дорж', 'support'),
  ('5f000000-0000-7000-8000-000000000032', 'sv-f', 'f@staff.test', 'Санхүү', 'finance');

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
CREATE FUNCTION pg_temp.h(p text) RETURNS bytea LANGUAGE sql AS $$ SELECT sha256(convert_to(p, 'UTF8')) $$;
CREATE FUNCTION pg_temp.new(p_staff text, p_user text, p_link text) RETURNS text LANGUAGE sql AS $$
  SELECT platform.create_support_view(('5f000000-0000-7000-8000-0000000000' || p_staff)::uuid, '5f000000-0000-7000-8000-000000000001',
    ('5f000000-0000-7000-8000-0000000000' || p_user)::uuid, 'Хүсэлт 12', pg_temp.h(p_link))::text
$$;
CREATE FUNCTION pg_temp.opened(p_link text, p_session text) RETURNS text LANGUAGE sql AS $$
  SELECT count(*)::text FROM app.open_support_view(pg_temp.h(p_link), pg_temp.h(p_session))
$$;
CREATE FUNCTION pg_temp.live(p_session text) RETURNS text LANGUAGE sql AS $$
  SELECT count(*)::text FROM app.support_view(pg_temp.h(p_session))
$$;

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT * FROM platform.support_view_users('5f000000-0000-7000-8000-000000000032', '5f000000-0000-7000-8000-000000000001')$$, '42501', 'санхүү жагсаалт харахгүй');
SELECT pg_temp.expect_eq((SELECT string_agg(name, ',') FROM platform.support_view_users('5f000000-0000-7000-8000-000000000031', '5f000000-0000-7000-8000-000000000001')),
  'Бат', 'зөвхөн идэвхтэй хэрэглэгч');
SELECT pg_temp.expect_error($$SELECT pg_temp.new('32', '21', 'l1')$$, '42501', 'санхүү эхлүүлэхгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.new('31', '22', 'l1')$$, 'P0002', 'хаагдсан хэрэглэгч');
SELECT pg_temp.new('31', '21', 'l1'), pg_temp.new('31', '21', 'l2'), pg_temp.new('31', '21', 'l3');
SELECT pg_temp.expect_error($$SELECT 1 FROM support_views$$, '42501', 'хүснэгтийг шууд уншихгүй');
RESET ROLE;
UPDATE support_views SET link_expires_at = now() - interval '1 second' WHERE link_hash = pg_temp.h('l2');

SELECT set_config('app.tenant_id', '5f000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq(pg_temp.opened('l1', 's1'), '0', 'өөр байгууллагаас нээгдэхгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', '5f000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$SELECT 1 FROM support_views$$, '42501', 'апп хүснэгтийг уншихгүй');
SELECT pg_temp.expect_eq(pg_temp.opened('l2', 's2'), '0', 'хугацаа дууссан холбоос');
SELECT pg_temp.expect_eq(pg_temp.opened('l1', 's1'), '1', 'нээгдэнэ');
SELECT pg_temp.expect_eq(pg_temp.opened('l1', 's9'), '0', 'хоёр дахь удаа нээгдэхгүй');
SELECT pg_temp.expect_eq(pg_temp.live('s1') || pg_temp.live('l1'), '10', 'session хүчинтэй, холбоосын token session биш');
SELECT pg_temp.expect_eq((SELECT string_agg(actor_kind || '|' || actor_name || '|' || object_name || '|' || (changes -> 'reason' ->> 'new'), ',')
  FROM audit_log WHERE object_type = 'support_view'), 'support|Дэмжлэг Дорж|Бат|Хүсэлт 12', 'эзэнд харагдах бүртгэл, амжилтгүй оролдлогогүй');
RESET ROLE;

SELECT set_config('app.tenant_id', '5f000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq(pg_temp.live('s1'), '0', 'өөр байгууллагад session байхгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', '5f000000-0000-7000-8000-000000000001', true);
UPDATE platform.staff SET status = 'disabled' WHERE id = '5f000000-0000-7000-8000-000000000031';
SELECT pg_temp.expect_eq(pg_temp.live('s1') || pg_temp.opened('l3', 's3'), '00', 'ажилтны эрх хасагдвал шууд хаагдана');
UPDATE platform.staff SET status = 'active' WHERE id = '5f000000-0000-7000-8000-000000000031';
SELECT pg_temp.expect_eq(pg_temp.live('s1'), '1', 'буцаж идэвхжсэн');
SELECT app.end_support_view((SELECT id FROM support_views WHERE session_hash = pg_temp.h('s1')));
SELECT pg_temp.expect_eq(pg_temp.live('s1'), '0', 'дуусгасан');
SELECT pg_temp.expect_eq(pg_temp.opened('l3', 's3'), '1', 'өөр холбоос');
UPDATE support_views SET started_at = now() - interval '61 minutes', expires_at = now() - interval '1 minute' WHERE session_hash = pg_temp.h('s3');
SELECT pg_temp.expect_eq(pg_temp.live('s3'), '0', 'цаг болоход дуусна');
SELECT pg_temp.expect_error($$UPDATE support_views SET expires_at = started_at + interval '2 hours'$$, '23514', '1 цагаас хэтрэхгүй');
ROLLBACK;
