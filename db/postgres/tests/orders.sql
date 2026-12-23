-- orders (20270105000100): tenant тусгаарлалт, төлөвийн шилжилт, дугаар, түүх, цэгийн хуулбар, жолоочийн эрх.
-- gps_app role-оор. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'Захиалга A', 10), ('bb000000-0000-7000-8000-000000000001', 'Захиалга B', 10);
INSERT INTO roles (id, tenant_id, builtin, name) VALUES
  ('ab000000-0000-7000-8000-0000000000e1', 'ab000000-0000-7000-8000-000000000001', 'dispatcher', 'Диспетчер');
INSERT INTO users (id, tenant_id, email, display_name, role_id) VALUES
  ('ab000000-0000-7000-8000-0000000000f1', 'ab000000-0000-7000-8000-000000000001', 'd@a.test', 'Д',
   'ab000000-0000-7000-8000-0000000000e1');
INSERT INTO places (id, tenant_id, name, location) VALUES
  ('ab000000-0000-7000-8000-0000000000c1', 'ab000000-0000-7000-8000-000000000001', 'Агуулах',
   ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326));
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
CREATE FUNCTION pg_temp.go(p_to text, p_reason text DEFAULT NULL, p_action uuid DEFAULT NULL) RETURNS text
  LANGUAGE sql AS $$
  SELECT app.transition_order((SELECT id FROM public.orders WHERE external_id = 'A-1'),
    'ab000000-0000-7000-8000-0000000000f1', p_to, p_reason, NULL, p_action, NULL, 'user') $$;

SELECT set_config('app.tenant_id', 'bb000000-0000-7000-8000-000000000001', true);
INSERT INTO orders (id, tenant_id, dropoff_address) VALUES
  ('bb000000-0000-7000-8000-0000000000a1', 'bb000000-0000-7000-8000-000000000001', 'B хаяг');
SELECT set_config('app.tenant_id', 'ab000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

INSERT INTO orders (tenant_id, external_id, dropoff_address) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'A-1', 'БЗД'), ('ab000000-0000-7000-8000-000000000001', 'A-2', 'СБД');
INSERT INTO orders (tenant_id, external_id, dropoff_place_id, dropoff_name, dropoff_address) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'A-3', 'ab000000-0000-7000-8000-0000000000c1', 'Агуулах', 'Агуулах');
SELECT pg_temp.expect_true((SELECT array_agg(number ORDER BY number) = '{1,2,3}' FROM orders), 'дугаар tenant бүрт 1-ээс');
SELECT pg_temp.expect_error($$INSERT INTO orders (tenant_id, dropoff_address) VALUES
  ('bb000000-0000-7000-8000-000000000001', 'x')$$, '42501', 'B-ийн нэрээр бичихгүй');
SELECT pg_temp.expect_error($$INSERT INTO orders (tenant_id, external_id, dropoff_address) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'A-1', 'x')$$, '23505', 'external_id давхардсан');
SELECT pg_temp.expect_error($$INSERT INTO orders (tenant_id, dropoff_address, pickup_from) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'x', now())$$, '23514', 'хаяггүй ачих цэг');
SELECT pg_temp.expect_error($$INSERT INTO orders (tenant_id, dropoff_address, dropoff_from, dropoff_to) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'x', now(), now() - interval '1 hour')$$, '23514', 'цонх урвуу');
SELECT pg_temp.expect_error($$UPDATE orders SET status = 'delivered'$$, '42501', 'төлөвийг шууд өөрчлөхгүй');
SELECT pg_temp.expect_error($$DELETE FROM orders$$, '42501', 'захиалга устахгүй');
SELECT pg_temp.expect_error($$INSERT INTO order_events (tenant_id, order_id, kind)
  SELECT tenant_id, id, 'status' FROM orders LIMIT 1$$, '42501', 'төлөвийн түүхийг шууд бичихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM order_counters$$, '42501', 'тоолуур хаалттай');

SELECT pg_temp.expect_true(app.transition_order('bb000000-0000-7000-8000-0000000000a1', NULL, 'delivered', NULL, NULL,
  NULL, NULL, 'user') = 'not_found', 'өөр tenant-ийн захиалга олдохгүй');
SELECT pg_temp.expect_true(pg_temp.go('assigned') = 'invalid', 'маршрутгүйгээр оноосон болохгүй');
SELECT pg_temp.expect_true(pg_temp.go('new') = 'invalid', 'new → new болохгүй');
SELECT pg_temp.expect_true(pg_temp.go('in_progress', NULL, 'ab000000-0000-7000-8000-00000000ac01') = 'ok', 'замдаа');
SELECT pg_temp.expect_true(pg_temp.go('in_progress', NULL, 'ab000000-0000-7000-8000-00000000ac01') = 'duplicate', 'давтан илгээсэн');
SELECT pg_temp.expect_error($$SELECT pg_temp.go('failed')$$, '23514', 'шалтгаангүй амжилтгүй');
SELECT pg_temp.expect_error($$SELECT pg_temp.go('delivered', 'absent')$$, '23514', 'хүргэсэнд шалтгаан хэрэггүй');
SELECT pg_temp.expect_true(pg_temp.go('failed', 'absent') = 'ok', 'амжилтгүй');
SELECT pg_temp.expect_true(pg_temp.go('delivered') = 'invalid', 'амжилтгүйгээс шууд хүргэсэн болохгүй');
SELECT pg_temp.expect_true(pg_temp.go('new') = 'ok', 'амжилтгүйг дахин нээх');
SELECT pg_temp.expect_true((SELECT attempt = 2 FROM orders WHERE external_id = 'A-1'), 'оролдлого 2');
SELECT pg_temp.expect_true(pg_temp.go('delivered') = 'ok', 'хүргэсэн');
SELECT pg_temp.expect_true(pg_temp.go('new') = 'ok', 'хүргэснийг буцаах');
SELECT pg_temp.expect_true((SELECT attempt = 2 AND status = 'new' FROM orders WHERE external_id = 'A-1'), 'андуурсныг буцаах нь оролдлого биш');
SELECT pg_temp.expect_true((SELECT string_agg(to_status, ',' ORDER BY id) = 'in_progress,failed,new,delivered,new'
  FROM order_events), 'түүх бүрэн');
SELECT pg_temp.expect_error($$UPDATE order_events SET note = 'x'$$, '42501', 'түүхийг засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM order_events$$, '42501', 'түүхийг устгахгүй');

UPDATE places SET address = 'Шинэ хаяг', location = ST_SetSRID(ST_MakePoint(107, 48), 4326);
SELECT pg_temp.expect_true((SELECT dropoff_address = 'Шинэ хаяг' AND ST_X(dropoff_location) = 107 FROM orders WHERE external_id = 'A-3'),
  'цэгийг засахад шинэ захиалга дагана');
SELECT app.transition_order((SELECT id FROM orders WHERE external_id = 'A-3'), NULL, 'in_progress', NULL, NULL, NULL, NULL, 'user');
UPDATE places SET address = 'Дахин', name = 'Агуулах 2';
SELECT pg_temp.expect_true((SELECT dropoff_address = 'Шинэ хаяг' FROM orders WHERE external_id = 'A-3'), 'явж буй захиалга хэвээр');
DELETE FROM places;
SELECT pg_temp.expect_true((SELECT dropoff_place_id IS NULL AND dropoff_address = 'Шинэ хаяг' FROM orders WHERE external_id = 'A-3'),
  'цэг устахад захиалгын хаяг үлдэнэ');
RESET ROLE;
SELECT pg_temp.expect_true(NOT EXISTS (SELECT FROM role_permissions p JOIN roles r ON r.tenant_id = p.tenant_id AND r.id = p.role_id
  WHERE r.builtin = 'driver' AND p.permission = 'orders.manage'), 'жолооч бүх захиалгыг удирдахгүй');
DO $$ BEGIN RAISE NOTICE 'orders: бүх тест давлаа'; END $$;
ROLLBACK;
