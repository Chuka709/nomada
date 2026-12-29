-- Чат (20270113000100): дараалал, давхардал, уншсан тэмдэг, засахгүй байх, тусгаарлалт.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ('ac000000-0000-7000-8000-000000000001', 'Чат A', 10, 'Asia/Ulaanbaatar'), ('ac000000-0000-7000-8000-000000000002', 'Чат B', 10, 'Asia/Ulaanbaatar');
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
CREATE FUNCTION pg_temp.post(p_driver uuid, p_id uuid, p_sender text, p_body text, p_at timestamptz DEFAULT now()) RETURNS text LANGUAGE sql AS $$
  SELECT r.result || ':' || r.message_seq FROM app.post_chat_message(p_driver, p_id, p_sender, NULL, p_body, NULL, NULL, NULL, p_at) r $$;
SELECT set_config('app.tenant_id', 'ac000000-0000-7000-8000-000000000001', true);
INSERT INTO drivers (id, tenant_id, name) VALUES ('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-000000000001', 'Бат'), ('ac000000-0000-7000-8000-0000000000d2', 'ac000000-0000-7000-8000-000000000001', 'Дорж');
INSERT INTO orders (id, tenant_id, dropoff_address) VALUES ('ac000000-0000-7000-8000-0000000000a1', 'ac000000-0000-7000-8000-000000000001', 'x');
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true(pg_temp.post('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-0000000000e1', 'driver', 'Сайн байна уу') = 'ok:1', 'эхний мессеж яриа нээнэ');
SELECT pg_temp.expect_true(pg_temp.post('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-0000000000e2', 'staff', 'Сайн') = 'ok:2', 'дараалал');
SELECT pg_temp.expect_true(pg_temp.post('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-0000000000e1', 'driver', 'Сайн байна уу') = 'duplicate:1', 'дахин илгээхэд давхардахгүй');
SELECT pg_temp.expect_true(pg_temp.post('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-0000000000e1', 'staff', 'x') = 'conflict:1', 'нөгөө талын id');
SELECT pg_temp.expect_true(pg_temp.post('ac000000-0000-7000-8000-0000000000d2', 'ac000000-0000-7000-8000-0000000000e1', 'driver', 'x') LIKE 'conflict%', 'өөр ярианы id');
SELECT pg_temp.expect_true(pg_temp.post('ac000000-0000-7000-8000-0000000000d2', 'ac000000-0000-7000-8000-0000000000e3', 'driver', 'x', now() + interval '1 day') = 'ok:1', 'яриа бүр өөрийн дугаартай');
SELECT pg_temp.expect_true((SELECT written_at <= received_at FROM chat_messages WHERE id = 'ac000000-0000-7000-8000-0000000000e3'), 'ирээдүйн цаггүй');
SELECT pg_temp.expect_true((SELECT last_seq = 2 AND last_driver_seq = 1 AND last_staff_seq = 2 FROM chat_threads WHERE driver_id = 'ac000000-0000-7000-8000-0000000000d1'), 'талуудын сүүлийнх');
SELECT pg_temp.expect_error($$SELECT pg_temp.post('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-0000000000e4', 'driver', '   ')$$, '23514', 'хоосон бичвэр');
SELECT pg_temp.expect_error($$SELECT pg_temp.post('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-0000000000e4', 'driver', repeat('а', 2001))$$, '23514', 'урт бичвэр');
SELECT pg_temp.expect_error($$SELECT app.post_chat_message('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-0000000000e4', 'driver', NULL, 'x', gen_random_uuid(), 'image/png', NULL, now())$$, '23514', 'бичвэр эсвэл зураг');
SELECT pg_temp.expect_true((SELECT last_seq = 2 FROM chat_threads WHERE driver_id = 'ac000000-0000-7000-8000-0000000000d1'), 'алдаа дугаар иддэггүй');
SELECT pg_temp.expect_error($$UPDATE chat_messages SET body = 'өөр'$$, '42501', 'засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM chat_messages$$, '42501', 'устгахгүй');
SELECT pg_temp.expect_error($$DELETE FROM chat_threads$$, '42501', 'яриа устгахгүй');
SELECT pg_temp.expect_error($$UPDATE chat_threads SET staff_read_seq = 3 WHERE driver_id = 'ac000000-0000-7000-8000-0000000000d1'$$, '23514', 'байхгүй мессежийг уншихгүй');
SELECT app.post_chat_message('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-0000000000e5', 'staff', NULL, NULL, gen_random_uuid(), 'image/jpeg', 'ac000000-0000-7000-8000-0000000000a1', now());
RESET ROLE;
DELETE FROM orders WHERE id = 'ac000000-0000-7000-8000-0000000000a1';
SELECT pg_temp.expect_true((SELECT order_id IS NULL AND photo_id IS NOT NULL FROM chat_messages WHERE id = 'ac000000-0000-7000-8000-0000000000e5'), 'захиалга устахад мессеж үлдэнэ');
CREATE FUNCTION pg_temp.post_file(p_type text, p_name text, p_size integer) RETURNS text LANGUAGE sql AS $$
  SELECT r.result FROM app.post_chat_message('ac000000-0000-7000-8000-0000000000d1', gen_random_uuid(), 'staff', NULL, NULL, gen_random_uuid(), p_type, NULL, now(), p_name, p_size) r $$;
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true(pg_temp.post_file('application/pdf', 'Падаан 5.pdf', 100) = 'ok', 'PDF хадгална');
SELECT pg_temp.expect_error($$SELECT pg_temp.post_file('application/pdf', NULL, NULL)$$, '23514', 'нэргүй файл');
SELECT pg_temp.expect_error($$SELECT pg_temp.post_file('image/png', 'a.png', 1)$$, '23514', 'зураг нэргүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.post_file('application/pdf', 'a/b.pdf', 1)$$, '23514', 'замтай нэр');
SELECT pg_temp.expect_error($$SELECT pg_temp.post_file('application/pdf', 'a.pdf', 10485761)$$, '23514', 'хэт том');
SELECT pg_temp.expect_error($$SELECT pg_temp.post_file('text/html', 'a.html', 1)$$, '23514', 'өөр төрөл');
RESET ROLE;
DELETE FROM drivers WHERE id = 'ac000000-0000-7000-8000-0000000000d1';
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM chat_messages WHERE tenant_id = 'ac000000-0000-7000-8000-000000000001'), 'жолоочийг устгахад яриа арилна');
SELECT set_config('app.tenant_id', 'ac000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM chat_messages) AND (SELECT count(*) = 0 FROM chat_threads), 'өөр байгууллагад харагдахгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.post('ac000000-0000-7000-8000-0000000000d2', 'ac000000-0000-7000-8000-0000000000e6', 'staff', 'x')$$, '23503', 'өөр байгууллагын жолоочид бичихгүй');
SELECT pg_temp.expect_error($$INSERT INTO chat_threads (tenant_id, driver_id) VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000d2')$$, '42501', 'өөр байгууллагад бичихгүй');
ROLLBACK;
