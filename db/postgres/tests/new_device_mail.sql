-- Шинэ төхөөрөмжийн и-мэйл (20270204000100): эрх, RLS, илгээлт, дахин оролдлого, хугацаа хэтрэлт.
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

-- Цагаас үл хамаарах: одоо 08:00–24:00 болж байх бүс сонгоно (UTC-ээс зөрүүгээр).
INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ('de000000-0000-7000-8000-0000000000a1', 'Нэвтрэлт A', 10, 'Asia/Hovd'),
                                                            ('de000000-0000-7000-8000-0000000000b1', 'Нэвтрэлт B', 10, 'Asia/Ulaanbaatar');
INSERT INTO roles (id, tenant_id, name) VALUES ('de000000-0000-7000-8000-000000000011', 'de000000-0000-7000-8000-0000000000a1', 'Менежер'),
                                               ('de000000-0000-7000-8000-000000000012', 'de000000-0000-7000-8000-0000000000b1', 'Менежер');
INSERT INTO users (id, tenant_id, email, display_name, role_id, status, timezone) VALUES
  ('de000000-0000-7000-8000-000000000021', 'de000000-0000-7000-8000-0000000000a1', 'one@login.test', 'Нэг', 'de000000-0000-7000-8000-000000000011', 'active', NULL),
  ('de000000-0000-7000-8000-000000000022', 'de000000-0000-7000-8000-0000000000a1', 'two@login.test', 'Хоёр', 'de000000-0000-7000-8000-000000000011', 'active', 'Asia/Tokyo'),
  ('de000000-0000-7000-8000-000000000023', 'de000000-0000-7000-8000-0000000000b1', 'b@login.test', 'Бусад', 'de000000-0000-7000-8000-000000000012', 'active', NULL);
SELECT pg_temp.expect_true((SELECT NOT bool_or(new_device_mail) FROM users WHERE tenant_id = 'de000000-0000-7000-8000-0000000000a1'), 'анхнаасаа унтраалттай');

SELECT set_config('app.tenant_id', 'de000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SET LOCAL ROLE gps_app;
INSERT INTO user_sessions (tenant_id, user_id, session_id, browser, os) VALUES
  ('de000000-0000-7000-8000-0000000000a1', 'de000000-0000-7000-8000-000000000021', 'login-session-1', 'Chrome', 'Windows'),
  ('de000000-0000-7000-8000-0000000000a1', 'de000000-0000-7000-8000-000000000022', 'login-session-2', NULL, NULL);
INSERT INTO user_login_mails (tenant_id, user_id, session_id) SELECT tenant_id, user_id, session_id FROM user_sessions;
SELECT pg_temp.expect_error($$SELECT 1 FROM user_login_mails$$, '42501', 'апп дарааллыг уншихгүй');
SELECT pg_temp.expect_error($$DELETE FROM user_login_mails$$, '42501', 'апп дарааллаас хасахгүй');
SELECT pg_temp.expect_error($$SELECT * FROM app.claim_login_mails(1)$$, '42501', 'апп илгээлтийг авахгүй');
SELECT pg_temp.expect_error($$INSERT INTO user_devices (tenant_id, user_id, device_hash)
  VALUES ('de000000-0000-7000-8000-0000000000b1', 'de000000-0000-7000-8000-000000000023', sha256('x'))$$, '42501', 'өөр байгууллагад бичихгүй');
SELECT pg_temp.expect_error($$INSERT INTO user_devices (tenant_id, user_id, device_hash)
  VALUES ('de000000-0000-7000-8000-0000000000a1', 'de000000-0000-7000-8000-000000000021', 'raw')$$, '23514', 'зөвхөн hash');
RESET ROLE;

SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_error($$SELECT 1 FROM user_login_mails$$, '42501', 'notify хүснэгтэд шууд хүрэхгүй');
RESET ROLE;
CREATE TEMP TABLE got AS SELECT * FROM app.claim_login_mails(1000) WHERE email LIKE '%@login.test';
SELECT pg_temp.expect_eq((SELECT string_agg(concat_ws('|', email, browser, os, timezone, attempt), ' ' ORDER BY email) FROM got),
  'one@login.test|Chrome|Windows|Asia/Hovd|1 two@login.test|Asia/Tokyo|1', 'хүний цагаар, байхгүй бол байгууллагынхаар');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_login_mails(1000) WHERE email LIKE '%@login.test'), '0', 'түрээс дуустал дахин авахгүй');
SELECT pg_temp.expect_eq((SELECT string_agg(app.finish_login_mail(tenant_id, user_id, session_id, attempt, email LIKE 'one%', false, 'x'), ' ' ORDER BY email) FROM got),
  'sent retry', 'илгээсэн, дахин оролдох');
SELECT pg_temp.expect_eq((SELECT app.finish_login_mail(tenant_id, user_id, session_id, attempt, true, false, NULL) FROM got WHERE email LIKE 'one%'), 'stale', 'хоёр дахь удаа');
SELECT pg_temp.expect_true((SELECT due_at = now() + interval '1 minute' FROM user_login_mails WHERE session_id = 'login-session-2'), 'минутын дараа');

UPDATE user_login_mails SET due_at = now(), created_at = now() - interval '25 hours' WHERE session_id = 'login-session-2';
SELECT count(*) FROM app.claim_login_mails(1000) \g /dev/null
SELECT pg_temp.expect_eq((SELECT state || ':' || error FROM user_login_mails WHERE session_id = 'login-session-2'), 'failed:email_service', 'хоногоос хуучныг илгээхгүй');
UPDATE user_login_mails SET state = 'pending', due_at = now(), created_at = now() WHERE session_id = 'login-session-2';
UPDATE users SET status = 'disabled' WHERE email = 'two@login.test';
SELECT count(*) FROM app.claim_login_mails(1000) \g /dev/null
SELECT pg_temp.expect_eq((SELECT state FROM user_login_mails WHERE session_id = 'login-session-2'), 'skipped', 'идэвхгүй хүнд илгээхгүй');
SELECT set_config('app.tenant_id', 'de000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SET LOCAL ROLE gps_app;
DELETE FROM user_sessions WHERE session_id = 'login-session-1';
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM user_login_mails WHERE tenant_id = 'de000000-0000-7000-8000-0000000000a1'), '1', 'session-той хамт цэвэрлэгдэнэ');
DO $$ BEGIN RAISE NOTICE 'new_device_mail: бүх шалгалт давлаа'; END $$;
ROLLBACK;
