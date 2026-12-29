-- announcements (20270226000100): ноорог далд, уншсан тэмдэглэгээний RLS, ажилтны эрх, дахин нийтлэх.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('5b000000-0000-7000-8000-000000000001', 'Мэдээ A', 1), ('5b000000-0000-7000-8000-000000000002', 'Мэдээ B', 1);
INSERT INTO roles (id, tenant_id, name, builtin) VALUES
  ('5b000000-0000-7000-8000-000000000011', '5b000000-0000-7000-8000-000000000001', 'Эзэн', 'owner'),
  ('5b000000-0000-7000-8000-000000000012', '5b000000-0000-7000-8000-000000000002', 'Эзэн', 'owner');
INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id) VALUES
  ('5b000000-0000-7000-8000-000000000021', '5b000000-0000-7000-8000-000000000001', 'an-a', 'a@test.local', 'А', '5b000000-0000-7000-8000-000000000011'),
  ('5b000000-0000-7000-8000-000000000022', '5b000000-0000-7000-8000-000000000002', 'an-b', 'b@test.local', 'Б', '5b000000-0000-7000-8000-000000000012');
INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('5b000000-0000-7000-8000-000000000031', 'an-s', 's@staff.test', 'Дэмжлэг', 'support'),
  ('5b000000-0000-7000-8000-000000000032', 'an-f', 'f@staff.test', 'Санхүү', 'finance');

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
CREATE FUNCTION pg_temp.seen() RETURNS text LANGUAGE sql AS $$
  SELECT count(*)::text FROM app.announcements WHERE id = '5b000000-0000-7000-8000-000000000101'
$$;

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT platform.save_announcement('5b000000-0000-7000-8000-000000000032', gen_random_uuid(), 'release', 'Гарчиг', 'x', NULL, NULL)$$,
  '42501', 'санхүү зарлал бичихгүй');
SELECT pg_temp.expect_error($$SELECT platform.publish_announcement('5b000000-0000-7000-8000-000000000031', gen_random_uuid(), NULL)$$, 'P0002', 'байхгүй зарлал');
SELECT pg_temp.expect_error($$SELECT * FROM app.announcements$$, '42501', 'хүснэгтийг шууд уншихгүй');
SELECT platform.save_announcement('5b000000-0000-7000-8000-000000000031', '5b000000-0000-7000-8000-000000000101', 'notice', ' Гарчиг ', 'Бичвэр',
  NULL, now() + interval '1 day');
RESET ROLE;

SELECT set_config('app.tenant_id', '5b000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq(pg_temp.seen(), '0', 'ноорог далд');
SELECT pg_temp.expect_error($$SELECT updated_by FROM app.announcements$$, '42501', 'ажилтан хэн болох нь харагдахгүй');
SELECT pg_temp.expect_error($$UPDATE app.announcements SET title = 'xxx'$$, '42501', 'харилцагч засахгүй');
RESET ROLE;

SET LOCAL ROLE gps_platform;
SELECT platform.publish_announcement('5b000000-0000-7000-8000-000000000031', '5b000000-0000-7000-8000-000000000101', now() + interval '1 hour');
RESET ROLE;
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq(pg_temp.seen(), '0', 'товлосон далд');
RESET ROLE;
SET LOCAL ROLE gps_platform;
SELECT platform.publish_announcement('5b000000-0000-7000-8000-000000000031', '5b000000-0000-7000-8000-000000000101', NULL);
RESET ROLE;

SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq(pg_temp.seen(), '1', 'нийтлэгдсэн');
INSERT INTO announcement_reads (tenant_id, user_id, announcement_id) VALUES
  ('5b000000-0000-7000-8000-000000000001', '5b000000-0000-7000-8000-000000000021', '5b000000-0000-7000-8000-000000000101');
SELECT pg_temp.expect_error($$INSERT INTO announcement_reads (tenant_id, user_id, announcement_id) VALUES
  ('5b000000-0000-7000-8000-000000000002', '5b000000-0000-7000-8000-000000000022', '5b000000-0000-7000-8000-000000000101')$$, '42501', 'өөр байгууллагын өмнөөс уншихгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', '5b000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM announcement_reads), '0', 'өөр байгууллагын уншсан нь харагдахгүй');
RESET ROLE;

SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq((SELECT state || ':' || readers || ':' || title FROM platform.announcements('5b000000-0000-7000-8000-000000000031',
  '5b000000-0000-7000-8000-000000000101')), 'live:1:Гарчиг', 'ажилтан уншсан тоог харна');
SELECT pg_temp.expect_error($$SELECT platform.delete_announcement('5b000000-0000-7000-8000-000000000031', '5b000000-0000-7000-8000-000000000101')$$,
  '55000', 'нийтлэгдсэнийг шууд устгахгүй');
SELECT platform.withdraw_announcement('5b000000-0000-7000-8000-000000000031', '5b000000-0000-7000-8000-000000000101');
SELECT platform.publish_announcement('5b000000-0000-7000-8000-000000000031', '5b000000-0000-7000-8000-000000000101', NULL);
SELECT pg_temp.expect_eq((SELECT readers::text FROM platform.announcements('5b000000-0000-7000-8000-000000000031',
  '5b000000-0000-7000-8000-000000000101')), '0', 'дахин нийтлэхэд бүх хүнд шинэ');
RESET ROLE;

ROLLBACK;
