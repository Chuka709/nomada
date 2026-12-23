-- driver_actions (20270112000100): цуцлахаас өмнөх хүргэлт, давхардал, бүртгэлийн дүрэм, тусгаарлалт.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ('ad000000-0000-7000-8000-000000000001', 'Үйлдэл A', 10, 'Asia/Ulaanbaatar'), ('ad000000-0000-7000-8000-000000000002', 'Үйлдэл B', 10, 'Asia/Ulaanbaatar');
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
CREATE FUNCTION pg_temp.go(p_id uuid, p_to text, p_at timestamptz, p_source text, p_reason text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT app.transition_order(p_id, NULL, p_to, p_reason, NULL, NULL, p_at, p_source) $$;
SELECT set_config('app.tenant_id', 'ad000000-0000-7000-8000-000000000001', true);
INSERT INTO orders (id, tenant_id, dropoff_address) VALUES
  ('ad000000-0000-7000-8000-0000000000a1', 'ad000000-0000-7000-8000-000000000001', 'x'),
  ('ad000000-0000-7000-8000-0000000000a2', 'ad000000-0000-7000-8000-000000000001', 'y');
INSERT INTO drivers (id, tenant_id, name) VALUES ('ad000000-0000-7000-8000-0000000000d1', 'ad000000-0000-7000-8000-000000000001', 'Бат');
SET LOCAL ROLE gps_app;
SELECT pg_temp.go('ad000000-0000-7000-8000-0000000000a1', 'cancelled', '2026-12-20T07:00Z', 'user'),
       pg_temp.go('ad000000-0000-7000-8000-0000000000a2', 'cancelled', '2026-12-20T07:00Z', 'user');
SELECT pg_temp.expect_true(pg_temp.go('ad000000-0000-7000-8000-0000000000a1', 'delivered', '2026-12-20T07:00Z', 'device') = 'invalid', 'цуцалсан мөчид, түүнээс хойш хүргэсэн нь хүчингүй');
SELECT pg_temp.expect_true(pg_temp.go('ad000000-0000-7000-8000-0000000000a1', 'delivered', '2026-12-20T06:59Z', 'user') = 'invalid', 'диспетчер эхлээд дахин нээнэ');
SELECT pg_temp.expect_true(pg_temp.go('ad000000-0000-7000-8000-0000000000a1', 'failed', '2026-12-20T06:59Z', 'device', 'absent') = 'invalid', 'цуцалсныг амжилтгүй болгохгүй');
SELECT pg_temp.expect_true(pg_temp.go('ad000000-0000-7000-8000-0000000000a1', 'delivered', '2026-12-20T06:59Z', 'device') = 'ok', 'цуцлахаас өмнө хүргэсэн нь хүчинтэй');
SELECT pg_temp.expect_true((SELECT status = 'delivered' AND status_at = '2026-12-20T06:59Z' FROM orders WHERE id = 'ad000000-0000-7000-8000-0000000000a1')
  AND (SELECT from_status = 'cancelled' AND source = 'device' FROM order_events WHERE order_id = 'ad000000-0000-7000-8000-0000000000a1' ORDER BY id DESC LIMIT 1), 'төлөв, түүх');

INSERT INTO driver_actions (tenant_id, id, driver_id, kind, order_id, occurred_at, result, problem) VALUES
  ('ad000000-0000-7000-8000-000000000001', 'ad000000-0000-7000-8000-0000000000e1', 'ad000000-0000-7000-8000-0000000000d1', 'deliver', 'ad000000-0000-7000-8000-0000000000a2', now(), 'review', 'status');
SELECT pg_temp.expect_error($$INSERT INTO driver_actions (tenant_id, id, kind, order_id, occurred_at, result) VALUES ('ad000000-0000-7000-8000-000000000001', 'ad000000-0000-7000-8000-0000000000e1', 'fail', 'ad000000-0000-7000-8000-0000000000a2', now(), 'applied')$$, '23505', 'нэг үйлдэл нэг удаа');
SELECT pg_temp.expect_error($$INSERT INTO driver_actions (tenant_id, id, kind, occurred_at, result) VALUES ('ad000000-0000-7000-8000-000000000001', gen_random_uuid(), 'deliver', now(), 'applied')$$, '23514', 'хүргэлтэд захиалга заавал');
SELECT pg_temp.expect_error($$INSERT INTO driver_actions (tenant_id, id, kind, route_id, occurred_at, result) VALUES ('ad000000-0000-7000-8000-000000000001', gen_random_uuid(), 'arrive', gen_random_uuid(), now(), 'applied')$$, '23514', 'ирсэнд цэг заавал');
SELECT pg_temp.expect_error($$INSERT INTO driver_actions (tenant_id, id, kind, route_id, occurred_at, result, problem) VALUES ('ad000000-0000-7000-8000-000000000001', gen_random_uuid(), 'start', gen_random_uuid(), now(), 'review', 'gone')$$, '23514', 'шалгах нь зөвхөн захиалга');
SELECT pg_temp.expect_error($$UPDATE driver_actions SET occurred_at = now()$$, '42501', 'цагийг засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM driver_actions$$, '42501', 'устгахгүй');
SELECT pg_temp.expect_error($$UPDATE driver_actions SET resolution = 'applied'$$, '23514', 'шийдсэн цаг заавал');
UPDATE driver_actions SET resolution = 'dismissed', resolved_at = now();
RESET ROLE;
DELETE FROM drivers WHERE id = 'ad000000-0000-7000-8000-0000000000d1';
SELECT pg_temp.expect_true((SELECT driver_id IS NULL AND resolution = 'dismissed' FROM driver_actions WHERE tenant_id = 'ad000000-0000-7000-8000-000000000001'), 'жолоочийг устгахад бүртгэл үлдэнэ');
SELECT set_config('app.tenant_id', 'ad000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM driver_actions), 'өөр байгууллагад харагдахгүй');
SELECT pg_temp.expect_error($$INSERT INTO driver_actions (tenant_id, id, kind, route_id, occurred_at, result) VALUES ('ad000000-0000-7000-8000-000000000001', gen_random_uuid(), 'start', gen_random_uuid(), now(), 'applied')$$, '42501', 'өөр байгууллагад бичихгүй');
ROLLBACK;
