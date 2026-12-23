-- Жолоочийн нэвтрэлт (20270111000100): и-мэйл, төлөв дагах, устгалт, тусгаарлалт. Нэг transaction, ROLLBACK.
\set ON_ERROR_STOP 1
\set T '''b5000000-0000-7000-8000-000000000001'''
\set T2 '''b5000000-0000-7000-8000-000000000002'''
BEGIN;
INSERT INTO tenants (id, name, unit_limit) VALUES (:T, 'Апп A', 10), (:T2, 'Апп B', 10);
INSERT INTO roles (id, tenant_id, name) VALUES ('b5000000-0000-7000-8000-0000000000a0', :T, 'Үүрэг'), ('b5000000-0000-7000-8000-0000000000a9', :T2, 'Үүрэг');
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

SELECT set_config('app.tenant_id', :T, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$INSERT INTO users (tenant_id, display_name, role_id) VALUES ('b5000000-0000-7000-8000-000000000001', 'x', 'b5000000-0000-7000-8000-0000000000a0')$$, '23514', 'ажилтанд и-мэйл заавал');
INSERT INTO users (id, tenant_id, idp_subject, display_name, role_id, kind) VALUES
  ('b5000000-0000-7000-8000-0000000000c1', :T, 'app-1', 'Бат', 'b5000000-0000-7000-8000-0000000000a0', 'driver'),
  ('b5000000-0000-7000-8000-0000000000c2', :T, 'app-2', 'Дорж', 'b5000000-0000-7000-8000-0000000000a0', 'driver');
INSERT INTO drivers (id, tenant_id, name, user_id, app_login) VALUES
  ('b5000000-0000-7000-8000-0000000000b1', :T, 'Бат', 'b5000000-0000-7000-8000-0000000000c1', '99112233'),
  ('b5000000-0000-7000-8000-0000000000b2', :T, 'Дорж', 'b5000000-0000-7000-8000-0000000000c2', '99112244');
SELECT pg_temp.expect_error($$INSERT INTO drivers (tenant_id, name, user_id) VALUES ('b5000000-0000-7000-8000-000000000001', 'x', 'b5000000-0000-7000-8000-0000000000c1')$$, '23505', 'нэг хэрэглэгч хоёр жолооч болохгүй');
INSERT INTO driver_app_invites (tenant_id, driver_id, token_hash, expires_at) VALUES (:T, 'b5000000-0000-7000-8000-0000000000b1', sha256('a'), now() + interval '1 day');
SELECT pg_temp.expect_error($$INSERT INTO driver_app_invites (tenant_id, driver_id, token_hash, expires_at) VALUES ('b5000000-0000-7000-8000-000000000001', 'b5000000-0000-7000-8000-0000000000b1', sha256('b'), now())$$, '23505', 'жолоочид нэг холбоос');

UPDATE drivers SET name = 'Бат-Эрдэнэ' WHERE id = 'b5000000-0000-7000-8000-0000000000b1';
SELECT pg_temp.expect_true((SELECT display_name = 'Бат-Эрдэнэ' AND status = 'active' FROM users WHERE id = 'b5000000-0000-7000-8000-0000000000c1'), 'нэр дагана');
UPDATE drivers SET status = 'archived' WHERE id = 'b5000000-0000-7000-8000-0000000000b1';
SELECT pg_temp.expect_true((SELECT status = 'disabled' FROM users WHERE id = 'b5000000-0000-7000-8000-0000000000c1'), 'ажлаас гарахад эрх хаагдана');
SELECT pg_temp.expect_true(NOT EXISTS (SELECT 1 FROM driver_app_invites), 'ажлаас гарахад холбоос хүчингүй');
UPDATE drivers SET status = 'active' WHERE id = 'b5000000-0000-7000-8000-0000000000b1';
SELECT pg_temp.expect_true((SELECT status = 'disabled' FROM users WHERE id = 'b5000000-0000-7000-8000-0000000000c1'), 'буцаахад эрх өөрөө нээгдэхгүй');
DELETE FROM drivers WHERE id = 'b5000000-0000-7000-8000-0000000000b2';
SELECT pg_temp.expect_true((SELECT status = 'disabled' AND idp_subject IS NULL AND display_name = 'Устгасан жолооч' FROM users WHERE id = 'b5000000-0000-7000-8000-0000000000c2'), 'устгахад хувийн мэдээлэл арилна');

RESET ROLE;
SELECT set_config('app.tenant_id', :T2, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true(NOT EXISTS (SELECT 1 FROM driver_app_invites) AND NOT EXISTS (SELECT 1 FROM users), 'өөр байгууллагад харагдахгүй');
ROLLBACK;
