-- Нэвтрэлтийн түүх (20270206000100, 20270211000100): эрх, байгууллага олох, давхардал, хязгаар, хөтчийн нэр, цэвэрлэгээ.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;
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

CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;

INSERT INTO tenants (id, name, unit_limit) VALUES ('1e000000-0000-7000-8000-0000000000a1', 'Түүх A', 10),
                                                   ('1e000000-0000-7000-8000-0000000000b1', 'Түүх B', 10);
INSERT INTO roles (id, tenant_id, name) VALUES ('1e000000-0000-7000-8000-000000000011', '1e000000-0000-7000-8000-0000000000a1', 'М'),
                                               ('1e000000-0000-7000-8000-000000000012', '1e000000-0000-7000-8000-0000000000b1', 'М');
INSERT INTO users (id, tenant_id, email, display_name, role_id, status, idp_subject) VALUES
  ('1e000000-0000-7000-8000-000000000021', '1e000000-0000-7000-8000-0000000000a1', 'a@hist.test', 'А', '1e000000-0000-7000-8000-000000000011', 'active', 'hist-a'),
  ('1e000000-0000-7000-8000-000000000022', '1e000000-0000-7000-8000-0000000000b1', 'b@hist.test', 'Б', '1e000000-0000-7000-8000-000000000012', 'active', 'hist-b');
INSERT INTO user_sessions (tenant_id, user_id, session_id, browser, os) VALUES
  ('1e000000-0000-7000-8000-0000000000a1', '1e000000-0000-7000-8000-000000000021', 'hist-session-1', 'Chrome', 'Windows');
DELETE FROM app.login_event_cursor;

CREATE FUNCTION pg_temp.ev(n integer, ago interval, subject text, error text, session text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('id', ('1e000000-0000-7000-9000-' || lpad(n::text, 12, '0')), 'at', floor(extract(epoch FROM now() - ago) * 1000)::bigint,
                            'subject', subject, 'error', error, 'session', session, 'ip', '203.0.113.9') $$;
CREATE FUNCTION pg_temp.seen(p_tenant uuid) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(concat_ws('|', right(id::text, 2), coalesce(failure, 'ok'), browser, os), ' ' ORDER BY id) FROM login_events WHERE tenant_id = p_tenant $$;

SELECT pg_temp.expect_true(app.login_events_since() IS NULL, 'анх уншаагүй');
SELECT pg_temp.expect_eq(app.record_login_events(jsonb_build_array(
  pg_temp.ev(1, '9 min', 'hist-a', NULL, 'hist-session-1'), pg_temp.ev(2, '8 min', 'hist-a', NULL, 'hist-session-1'),
  pg_temp.ev(3, '7 min', 'hist-a', 'invalid_user_credentials', NULL), pg_temp.ev(4, '6 min', 'hist-a', 'user_temporarily_disabled', NULL),
  pg_temp.ev(5, '5 min', 'hist-b', 'user_disabled', NULL), pg_temp.ev(6, '4 min', 'hist-b', 'expired_code', NULL),
  pg_temp.ev(7, '3 min', NULL, 'user_not_found', NULL), pg_temp.ev(8, '2 min', 'nobody', NULL, 'x'), pg_temp.ev(9, '91 days', 'hist-a', NULL, 'old')))::text,
  '5', 'танигдаагүй, хуучин, нэг session-ий давтан нэвтрэлт орохгүй');
SELECT pg_temp.expect_eq(pg_temp.seen('1e000000-0000-7000-8000-0000000000a1'), '01|ok|Chrome|Windows 03|credentials 04|locked', 'хөтчийн нэртэй, шалтгаантай');
SELECT pg_temp.expect_eq(pg_temp.seen('1e000000-0000-7000-8000-0000000000b1'), '05|disabled 06|other', 'өөрийн байгууллагадаа');
SELECT pg_temp.expect_eq(app.record_login_events(jsonb_build_array(pg_temp.ev(3, '7 min', 'hist-a', 'invalid_user_credentials', NULL)))::text, '0', 'давтан уншилт');
SELECT pg_temp.expect_true(abs(extract(epoch FROM app.login_events_since() - (now() - interval '2 min'))) < 0.01, 'заагч ухрахгүй');
SELECT app.record_login_events('[]') \g /dev/null
SELECT pg_temp.expect_true(abs(extract(epoch FROM app.login_events_since() - (now() - interval '2 min'))) < 0.01, 'хоосон хуудас заагчийг хөдөлгөхгүй');

-- Хөтчийн нэр хожуу ирвэл нөхөгдөнө.
SELECT app.record_login_events(jsonb_build_array(pg_temp.ev(10, '1 min', 'hist-a', NULL, 'hist-session-2'))) \g /dev/null
INSERT INTO user_sessions (tenant_id, user_id, session_id, browser, os) VALUES
  ('1e000000-0000-7000-8000-0000000000a1', '1e000000-0000-7000-8000-000000000021', 'hist-session-2', 'Safari', 'iPhone');
SELECT app.record_login_events('[]') \g /dev/null
DELETE FROM user_sessions WHERE session_id LIKE 'hist-session-%';
SELECT pg_temp.expect_eq((SELECT browser || os FROM login_events WHERE session_id = 'hist-session-2'), 'SafariiPhone', 'session цэвэрлэгдсэн ч нэр үлдэнэ');

-- Нууц үг таах халдлага.
SELECT pg_temp.expect_eq(app.record_login_events((SELECT jsonb_agg(pg_temp.ev(1000 + n, '30 sec', 'hist-b', 'invalid_user_credentials', NULL)) FROM generate_series(1, 150) n))::text,
  '98', 'цагт 100-аас олныг хадгалахгүй');
SELECT pg_temp.expect_eq(app.record_login_events(jsonb_build_array(pg_temp.ev(2000, '10 sec', 'hist-b', NULL, 'hist-in')))::text, '1', 'амжилттай нэвтрэлт хязгаарт хамаарахгүй');
UPDATE login_events SET at = now() - interval '91 days' WHERE tenant_id = '1e000000-0000-7000-8000-0000000000b1' AND failure = 'other';
SELECT app.record_login_events('[]') \g /dev/null
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM login_events WHERE failure = 'other' AND tenant_id = '1e000000-0000-7000-8000-0000000000b1'), '0', '90 хоногийн дараа устна');

SELECT set_config('app.tenant_id', '1e000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(DISTINCT tenant_id)::text FROM login_events), '1', 'апп зөвхөн өөрийн байгууллагыг');
SELECT pg_temp.expect_error($$DELETE FROM login_events$$, '42501', 'апп устгахгүй');
SELECT pg_temp.expect_error($$UPDATE login_events SET failure = NULL$$, '42501', 'апп засахгүй');
SELECT pg_temp.expect_error($$SELECT app.record_login_events('[]')$$, '42501', 'апп бичихгүй');
RESET ROLE;
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_error($$SELECT 1 FROM login_events$$, '42501', 'notify шууд уншихгүй');
SELECT pg_temp.expect_ok($$SELECT app.record_login_events('[]')$$, 'notify бичнэ');
RESET ROLE;

-- Жолооч: ажилтны realm-ийн `sub` жолооч болохгүй, эсрэгээр ч мөн; заагч тус тусдаа.
INSERT INTO users (id, tenant_id, display_name, role_id, status, idp_subject, kind) VALUES
  ('1e000000-0000-7000-8000-000000000031', '1e000000-0000-7000-8000-0000000000a1', 'Жолооч', '1e000000-0000-7000-8000-000000000011', 'active', 'hist-d', 'driver');
INSERT INTO drivers (id, tenant_id, name, user_id) VALUES
  ('1e000000-0000-7000-8000-000000000041', '1e000000-0000-7000-8000-0000000000a1', 'Жолооч', '1e000000-0000-7000-8000-000000000031');
SELECT pg_temp.expect_true(app.login_events_since('driver') IS NULL, 'жолоочийн realm анх уншаагүй');
SELECT app.login_events_since() AS staff_at \gset
SELECT pg_temp.expect_eq(app.record_login_events(jsonb_build_array(pg_temp.ev(50, '3 min', 'hist-a', NULL, 'd1'), pg_temp.ev(51, '3 min', 'hist-d', NULL, 'd1'),
  pg_temp.ev(52, '1 min', 'hist-d', 'invalid_user_credentials', NULL)), 'driver')::text, '2', 'жолоочийн realm-д зөвхөн жолооч');
SELECT pg_temp.expect_eq(app.record_login_events(jsonb_build_array(pg_temp.ev(53, '5 min', 'hist-d', NULL, 'd2')))::text, '0', 'ажилтны realm-д жолооч алга');
SELECT pg_temp.expect_true(app.login_events_since() = :'staff_at'::timestamptz AND app.login_events_since('driver') > now() - interval '61 sec', 'заагч тусдаа');
SELECT set_config('app.tenant_id', '1e000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SET LOCAL ROLE gps_app;
DELETE FROM drivers WHERE id = '1e000000-0000-7000-8000-000000000041';
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM login_events WHERE user_id = '1e000000-0000-7000-8000-000000000031'), '0', 'жолоочтой хамт түүх нь устна');

-- Суурилуулагч: тусдаа хүснэгт, харилцагчийн API хүрэхгүй.
INSERT INTO app.installers (id, login, idp_subject) VALUES ('1e000000-0000-7000-8000-000000000051', '99887766', 'hist-i');
SELECT count(*) AS shown FROM login_events \gset
SELECT pg_temp.expect_eq(app.record_login_events(jsonb_build_array(pg_temp.ev(60, '3 min', 'hist-i', NULL, 'i1'), pg_temp.ev(61, '2 min', 'hist-i', NULL, 'i1'),
  pg_temp.ev(62, '1 min', 'hist-i', 'user_temporarily_disabled', NULL), pg_temp.ev(63, '1 min', 'hist-a', NULL, 'i2')), 'installer')::text, '2', 'суурилуулагч');
SELECT pg_temp.expect_eq((SELECT string_agg(coalesce(failure, 'ok'), ' ' ORDER BY id) FROM app.installer_login_events WHERE installer_id = '1e000000-0000-7000-8000-000000000051'), 'ok locked', 'үр дүн');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM login_events), :'shown', 'байгууллагын түүхэнд орохгүй');
SELECT pg_temp.expect_eq(app.record_login_events((SELECT jsonb_agg(pg_temp.ev(3000 + n, '30 sec', 'hist-i', 'invalid_user_credentials', NULL)) FROM generate_series(1, 150) n), 'installer')::text,
  '99', 'суурилуулагчид ч цагт 100');
SELECT pg_temp.expect_error($$SELECT app.record_login_events('[{"at": 1}]', 'nope')$$, '23514', 'танихгүй realm');
UPDATE app.installer_login_events SET at = now() - interval '91 days' WHERE failure = 'locked' AND installer_id = '1e000000-0000-7000-8000-000000000051';
SELECT app.record_login_events('[]') \g /dev/null
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.installer_login_events WHERE failure = 'locked' AND installer_id = '1e000000-0000-7000-8000-000000000051'), '0', 'мөн 90 хоног');
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$SELECT 1 FROM app.installer_login_events$$, '42501', 'апп суурилуулагчийн түүх уншихгүй');
RESET ROLE;
DO $$ BEGIN RAISE NOTICE 'login_events: бүх шалгалт давлаа'; END $$;
ROLLBACK;
