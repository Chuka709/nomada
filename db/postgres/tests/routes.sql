-- routes (20270106000100): tenant тусгаарлалт, оноох/хасах, төлөвийн холбоо, харагдах маршрут.
-- gps_app role-оор. Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES ('ab000000-0000-7000-8000-000000000001', 'Маршрут A', 10), ('bb000000-0000-7000-8000-000000000001', 'Маршрут B', 10);
INSERT INTO roles (id, tenant_id, builtin, name) VALUES ('ab000000-0000-7000-8000-0000000000e1', 'ab000000-0000-7000-8000-000000000001', 'dispatcher', 'Диспетчер');
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access) VALUES
  ('ab000000-0000-7000-8000-0000000000f1', 'ab000000-0000-7000-8000-000000000001', 'all@a.test', 'Бүгд', 'ab000000-0000-7000-8000-0000000000e1', 'all'),
  ('ab000000-0000-7000-8000-0000000000f2', 'ab000000-0000-7000-8000-000000000001', 'grp@a.test', 'Бүлэг', 'ab000000-0000-7000-8000-0000000000e1', 'groups');
INSERT INTO units (id, tenant_id, name) VALUES
  ('ab000000-0000-7000-8000-0000000000d1', 'ab000000-0000-7000-8000-000000000001', 'A машин'), ('ab000000-0000-7000-8000-0000000000d2', 'ab000000-0000-7000-8000-000000000001', 'A нууц'), ('bb000000-0000-7000-8000-0000000000d1', 'bb000000-0000-7000-8000-000000000001', 'B машин');
INSERT INTO unit_groups (id, tenant_id, name) VALUES ('ab000000-0000-7000-8000-000000000091', 'ab000000-0000-7000-8000-000000000001', 'Бүлэг');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-000000000091', 'ab000000-0000-7000-8000-0000000000d1');
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000f2', 'ab000000-0000-7000-8000-000000000091');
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
CREATE FUNCTION pg_temp.st(p_id uuid) RETURNS text LANGUAGE sql AS $$
  SELECT status || ' ' || coalesce(right(route_id::text, 2), '-') FROM public.orders WHERE id = p_id $$;
CREATE FUNCTION pg_temp.go(p_id uuid, p_to text, p_reason text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT app.transition_order(p_id, NULL, p_to, p_reason, NULL, NULL, NULL, 'user') $$;

SELECT set_config('app.tenant_id', 'bb000000-0000-7000-8000-000000000001', true);
INSERT INTO routes (id, tenant_id, unit_id, service_date, start_at) VALUES
  ('bb000000-0000-7000-8000-0000000000a1', 'bb000000-0000-7000-8000-000000000001', 'bb000000-0000-7000-8000-0000000000d1', '2026-12-24', '2026-12-24T01:00Z');
SELECT set_config('app.tenant_id', 'ab000000-0000-7000-8000-000000000001', true);
INSERT INTO orders (id, tenant_id, dropoff_address) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-000000000001', 'x'), ('ab000000-0000-7000-8000-000000000002', 'ab000000-0000-7000-8000-000000000001', 'y');
SET LOCAL ROLE gps_app;

INSERT INTO routes (id, tenant_id, unit_id, service_date, start_at) VALUES
  ('ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000d1', '2026-12-24', '2026-12-24T01:00Z'),
  ('ab000000-0000-7000-8000-0000000000a2', 'ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000d2', '2026-12-24', '2026-12-24T01:00Z');
SELECT pg_temp.expect_true((SELECT count(*) = 2 FROM routes), 'B-ийн маршрут харагдахгүй');
SELECT pg_temp.expect_error($$INSERT INTO routes (tenant_id, unit_id, service_date, start_at) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'bb000000-0000-7000-8000-0000000000d1', '2026-12-24', now())$$, '23503', 'B-ийн машинд маршрут үүсгэхгүй');
SELECT pg_temp.expect_error($$INSERT INTO routes (tenant_id, unit_id, service_date, start_at, return_to_start) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000d1', '2026-12-24', now(), true)$$, '23514', 'эхлэх газаргүй бол буцахгүй');
SELECT pg_temp.expect_error($$UPDATE orders SET route_id = 'ab000000-0000-7000-8000-0000000000a1'$$, '42501', 'маршрутад шууд оноохгүй');
SELECT pg_temp.expect_true((SELECT count(*) = 2 FROM app.visible_route_ids('ab000000-0000-7000-8000-0000000000f1')), 'бүх машинтай хүн бүх маршрутыг');
SELECT pg_temp.expect_true((SELECT array_agg(route_id) = ARRAY['ab000000-0000-7000-8000-0000000000a1'::uuid] FROM app.visible_route_ids('ab000000-0000-7000-8000-0000000000f2')),
  'бүлгийн хүн зөвхөн өөрийн машиных');

SELECT pg_temp.expect_true(app.assign_order('ab000000-0000-7000-8000-000000000001', 'bb000000-0000-7000-8000-0000000000a1', NULL, '{}') = 'not_found', 'B-ийн маршрутад оноохгүй');
SELECT pg_temp.expect_true(app.assign_order('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-0000000000f1', '{"unit":"A"}') = 'ok', 'оноох');
SELECT pg_temp.expect_true(pg_temp.st('ab000000-0000-7000-8000-000000000001') = 'assigned a1', 'оноосон төлөв');
SELECT pg_temp.expect_true((SELECT to_status = 'assigned' AND changes = '{"route":[null,{"unit":"A"}]}' FROM order_events),
  'оноосон түүх');
SELECT pg_temp.expect_true(app.assign_order('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a2', NULL, '{}') = 'invalid', 'хоёр маршрутад зэрэг орохгүй');
SELECT pg_temp.expect_true(app.assign_order('ab000000-0000-7000-8000-000000000001', NULL, NULL, '{}') = 'ok', 'хасах');
SELECT pg_temp.expect_true(pg_temp.st('ab000000-0000-7000-8000-000000000001') = 'new -', 'хассан төлөв');
SELECT pg_temp.expect_true(app.assign_order('ab000000-0000-7000-8000-000000000001', NULL, NULL, '{}') = 'invalid', 'маршрутгүйг хасахгүй');

SELECT app.assign_order('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', NULL, '{}');
SELECT pg_temp.expect_true(pg_temp.go('ab000000-0000-7000-8000-000000000001', 'in_progress') = 'ok', 'замдаа');
SELECT pg_temp.expect_true(app.assign_order('ab000000-0000-7000-8000-000000000001', NULL, NULL, '{}') = 'invalid', 'замд гарсныг хасахгүй');
SELECT pg_temp.expect_error($$DELETE FROM routes WHERE id = 'ab000000-0000-7000-8000-0000000000a1'$$, '23503', 'захиалгатай маршрут устахгүй');
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000001', 'delivered');
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000001', 'new');
SELECT pg_temp.expect_true(pg_temp.st('ab000000-0000-7000-8000-000000000001') = 'assigned a1', 'андуурч хүргэсэн гэснийг буцаахад маршрутдаа');
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000001', 'failed', 'absent');
SELECT pg_temp.expect_true(pg_temp.st('ab000000-0000-7000-8000-000000000001') = 'failed a1', 'амжилтгүй нь маршруттайгаа');
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000001', 'new');
SELECT pg_temp.expect_true(pg_temp.st('ab000000-0000-7000-8000-000000000001') = 'new -', 'дахин оролдлого маршрутгүй');

SELECT app.assign_order('ab000000-0000-7000-8000-000000000002', 'ab000000-0000-7000-8000-0000000000a1', NULL, '{}');
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000002', 'cancelled');
SELECT pg_temp.expect_true(app.assign_order('ab000000-0000-7000-8000-000000000002', NULL, NULL, '{}') = 'ok', 'цуцалсныг хасах');
SELECT pg_temp.expect_true(pg_temp.st('ab000000-0000-7000-8000-000000000002') = 'cancelled -', 'цуцалсан хэвээр');

INSERT INTO route_stops (id, tenant_id, route_id, position, address, location) VALUES
  ('ab000000-0000-7000-8000-000000000051', 'ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 1, 'x', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326)),
  ('ab000000-0000-7000-8000-000000000052', 'ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 2, 'y', ST_SetSRID(ST_MakePoint(106.8, 47.9), 4326));
UPDATE route_stops SET position = 3 - position;
SET CONSTRAINTS ALL IMMEDIATE;
SELECT pg_temp.expect_true((SELECT position = 2 FROM route_stops WHERE id = 'ab000000-0000-7000-8000-000000000051'), 'дараалал солих');
SELECT pg_temp.expect_error($$INSERT INTO route_stop_orders VALUES
  ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a2', 'ab000000-0000-7000-8000-000000000051', 'ab000000-0000-7000-8000-000000000001', 'dropoff')$$, '23503', 'өөр маршрутын цэг');
INSERT INTO route_stop_orders VALUES ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'ab000000-0000-7000-8000-000000000001', 'dropoff');
DELETE FROM routes WHERE id = 'ab000000-0000-7000-8000-0000000000a1';
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM route_stops) AND (SELECT count(*) = 0 FROM route_stop_orders), 'цэгүүд дагаж устана');
RESET ROLE;

UPDATE units SET status = 'deleted', deleted_at = now() WHERE id = 'ab000000-0000-7000-8000-0000000000d2';
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM app.visible_route_ids('ab000000-0000-7000-8000-0000000000f1')), 'устгасан машины маршрут бүх машинтай хүнд');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.visible_route_ids('ab000000-0000-7000-8000-0000000000f2')), 'бүлгийн хүнд үгүй');
RESET ROLE;
DO $$ BEGIN RAISE NOTICE 'routes: бүх тест давлаа'; END $$;
ROLLBACK;
