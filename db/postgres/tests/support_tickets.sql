-- support_tickets (20270225000100): хүсэлт, мессеж, RLS, дотоод тэмдэглэл, ажилтны эрх, и-мэйлийн дараалал.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('5a000000-0000-7000-8000-000000000001', 'Хүсэлт A', 1), ('5a000000-0000-7000-8000-000000000002', 'Хүсэлт B', 1);
INSERT INTO roles (id, tenant_id, name, builtin) VALUES
  ('5a000000-0000-7000-8000-000000000011', '5a000000-0000-7000-8000-000000000001', 'Эзэн', 'owner'),
  ('5a000000-0000-7000-8000-000000000012', '5a000000-0000-7000-8000-000000000002', 'Эзэн', 'owner');
INSERT INTO users (id, tenant_id, idp_subject, email, display_name, role_id) VALUES
  ('5a000000-0000-7000-8000-000000000021', '5a000000-0000-7000-8000-000000000001', 'st-a', 'a@test.local', 'А хүн', '5a000000-0000-7000-8000-000000000011'),
  ('5a000000-0000-7000-8000-000000000022', '5a000000-0000-7000-8000-000000000002', 'st-b', 'b@test.local', 'Б хүн', '5a000000-0000-7000-8000-000000000012');
INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('5a000000-0000-7000-8000-000000000031', 'st-s', 's@staff.test', 'Дэмжлэг', 'support'),
  ('5a000000-0000-7000-8000-000000000032', 'st-i', 'i@staff.test', 'Суурилуулагч', 'installer');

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
CREATE FUNCTION pg_temp.open(n integer, u text, OUT r text) LANGUAGE sql AS $$
  SELECT app.open_support_ticket(('5a000000-0000-7000-8000-0000000001' || lpad(n::text, 2, '0'))::uuid, u::uuid, 'Гарчиг', 'problem', n = 2, 'Бичвэр')
$$;

SELECT set_config('app.tenant_id', '5a000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq(pg_temp.open(1, '5a000000-0000-7000-8000-000000000021'), 'ok', 'хүсэлт нээх');
SELECT pg_temp.expect_eq(pg_temp.open(1, '5a000000-0000-7000-8000-000000000021'), 'duplicate', 'дахин илгээсэн нь нэг');
SELECT pg_temp.expect_error($$SELECT pg_temp.open(3, '5a000000-0000-7000-8000-000000000022')$$, '23503', 'өөр байгууллагын хүнээр нээхгүй');
SELECT pg_temp.expect_eq(app.post_support_message('5a000000-0000-7000-8000-000000000101', '5a000000-0000-7000-8000-000000000201',
  '5a000000-0000-7000-8000-000000000021', 'Нэмэлт'), 'ok', 'нэмж бичих');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM support_mails), '1', 'хариу хүлээж байхад манайд нэг л и-мэйл');
SELECT pg_temp.expect_error($$INSERT INTO support_messages (tenant_id, ticket_id, id, staff_id, staff_name, body) VALUES
  ('5a000000-0000-7000-8000-000000000001', '5a000000-0000-7000-8000-000000000101', gen_random_uuid(), gen_random_uuid(), 'x', 'x')$$,
  '42501', 'харилцагч ажилтны нэрээр бичихгүй');
RESET ROLE;

-- Ажилтан: дотоод тэмдэглэл төлөв солихгүй, хариу ээлж шилжүүлнэ.
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT platform.support_tickets('5a000000-0000-7000-8000-000000000032', 'open', NULL, 10)$$, '42501', 'суурилуулагч харахгүй');
SELECT pg_temp.expect_error($$SELECT platform.reply_support_ticket('5a000000-0000-7000-8000-000000000032', '5a000000-0000-7000-8000-000000000101',
  gen_random_uuid(), 'x', false)$$, '42501', 'суурилуулагч хариулахгүй');
SELECT pg_temp.expect_eq(platform.reply_support_ticket('5a000000-0000-7000-8000-000000000031', '5a000000-0000-7000-8000-000000000101',
  '5a000000-0000-7000-8000-000000000301', 'Дотоод нууц', true), 'ok', 'дотоод тэмдэглэл');
SELECT pg_temp.expect_eq((SELECT status || ':' || jsonb_array_length(messages) FROM platform.support_ticket('5a000000-0000-7000-8000-000000000031',
  '5a000000-0000-7000-8000-000000000101')), 'open:3', 'ажилтан тэмдэглэлийг харна, төлөв хэвээр');
SELECT pg_temp.expect_eq(platform.reply_support_ticket('5a000000-0000-7000-8000-000000000031', '5a000000-0000-7000-8000-000000000101',
  '5a000000-0000-7000-8000-000000000302', 'Хариу', false), 'ok', 'хариу');
SELECT pg_temp.expect_eq(platform.reply_support_ticket('5a000000-0000-7000-8000-000000000031', '5a000000-0000-7000-8000-000000000101',
  '5a000000-0000-7000-8000-000000000302', 'Хариу', false), 'duplicate', 'хариу давхардахгүй');
SELECT pg_temp.expect_error($$SELECT platform.close_support_ticket('5a000000-0000-7000-8000-000000000031', gen_random_uuid())$$, 'P0002', 'байхгүй хүсэлт');
RESET ROLE;

SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT string_agg(body, ',' ORDER BY created_at) FROM support_messages), 'Бичвэр,Нэмэлт,Хариу', 'дотоод тэмдэглэл харилцагчид харагдахгүй');
SELECT pg_temp.expect_eq((SELECT status || ':' || unread FROM support_tickets), 'answered:true', 'хариу ирсэн, уншаагүй');
RESET ROLE;

-- И-мэйл: хайрцаг тохируулаагүй бол манайх алгасна, хариуных явна.
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq((SELECT string_agg(kind || ':' || email, ',') FROM app.claim_support_mails(10, false)
  WHERE tenant_id = '5a000000-0000-7000-8000-000000000001'), 'reply:a@test.local', 'хариуны и-мэйл бичсэн хүнд');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(kind || ':' || state, ',' ORDER BY kind) FROM support_mails WHERE tenant_id = '5a000000-0000-7000-8000-000000000001'),
  'inbox:skipped,reply:pending', 'хайрцаггүй бол алгасна');

-- Хаасны дараа бичвэл дахин нээгдэнэ, манайд дахин мэдэгдэнэ.
SET LOCAL ROLE gps_platform;
SELECT platform.close_support_ticket('5a000000-0000-7000-8000-000000000031', '5a000000-0000-7000-8000-000000000101');
RESET ROLE;
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT status FROM support_tickets), 'closed', 'хаагдсан');
SELECT app.post_support_message('5a000000-0000-7000-8000-000000000101', '5a000000-0000-7000-8000-000000000202', '5a000000-0000-7000-8000-000000000021', 'Дахиад');
SELECT pg_temp.expect_eq((SELECT status FROM support_tickets), 'open', 'дахин нээгдсэн');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM support_mails WHERE kind = 'inbox' AND state = 'pending'), '1', 'манайд дахин мэдэгдэнэ');
SELECT pg_temp.open(n, '5a000000-0000-7000-8000-000000000021') FROM generate_series(2, 10) n;
SELECT pg_temp.expect_eq(pg_temp.open(11, '5a000000-0000-7000-8000-000000000021'), 'limit', 'хоногт 10 хүсэлт');
RESET ROLE;
SELECT set_config('app.tenant_id', '5a000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM support_tickets), '0', 'өөр байгууллага харахгүй');
SELECT pg_temp.expect_eq(app.post_support_message('5a000000-0000-7000-8000-000000000101', gen_random_uuid(),
  '5a000000-0000-7000-8000-000000000022', 'x'), 'missing', 'өөр байгууллагын хүсэлтэд бичихгүй');
RESET ROLE;
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_eq((SELECT (array_agg(urgent))[1]::text FROM platform.support_tickets('5a000000-0000-7000-8000-000000000031', 'open',
  '5a000000-0000-7000-8000-000000000001', 50)), 'true', 'яаралтай нь эхэнд');
RESET ROLE;

ROLLBACK;
