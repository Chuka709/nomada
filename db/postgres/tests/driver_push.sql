-- Жолоочийн push (20270114000100): нэгтгэх, уншсаныг алгасах, түрээс, дахин оролдох, хасах, тусгаарлалт.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;
INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ('ad000000-0000-7000-8000-000000000001', 'Push A', 10, 'Asia/Ulaanbaatar'), ('ad000000-0000-7000-8000-000000000002', 'Push B', 10, 'Asia/Ulaanbaatar');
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
CREATE FUNCTION pg_temp.tell() RETURNS void LANGUAGE sql AS $$
  SELECT app.post_chat_message('ad000000-0000-7000-8000-0000000000d1', gen_random_uuid(), 'staff', NULL, 'x', NULL, NULL, NULL, now()) $$;
CREATE FUNCTION pg_temp.ripe() RETURNS void LANGUAGE sql AS $$
  UPDATE driver_pushes SET due_at = now() WHERE due_at IS NOT NULL AND claim_id IS NULL $$;
CREATE TEMP TABLE got (tenant_id uuid, device_id uuid, kind text, claim_id uuid, endpoint text, p256dh text, auth text);
CREATE FUNCTION pg_temp.take() RETURNS bigint LANGUAGE sql AS $$
  DELETE FROM got;
  INSERT INTO got SELECT * FROM app.claim_driver_pushes(10);
  SELECT count(*) FROM got $$;
CREATE FUNCTION pg_temp.done(ok boolean, gone boolean DEFAULT false, permanent boolean DEFAULT false, after integer DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(app.finish_driver_push(tenant_id, device_id, kind, claim_id, ok, gone, permanent, 'http_status', after), ',') FROM got $$;
SELECT set_config('app.tenant_id', 'ad000000-0000-7000-8000-000000000001', true);
INSERT INTO roles (tenant_id, name, builtin) VALUES ('ad000000-0000-7000-8000-000000000001', 'Жолооч', 'driver') ON CONFLICT DO NOTHING;
INSERT INTO users (id, tenant_id, idp_subject, kind, role_id, display_name)
SELECT 'ad000000-0000-7000-8000-0000000000b1', r.tenant_id, 'push-test', 'driver', r.id, 'Бат' FROM roles r
 WHERE r.tenant_id = 'ad000000-0000-7000-8000-000000000001' AND r.builtin = 'driver';
INSERT INTO units (id, tenant_id, name) VALUES ('ad000000-0000-7000-8000-0000000000c1', 'ad000000-0000-7000-8000-000000000001', 'A');
INSERT INTO drivers (id, tenant_id, name, user_id, app_login, app_activated_at) VALUES
 ('ad000000-0000-7000-8000-0000000000d1', 'ad000000-0000-7000-8000-000000000001', 'Бат', 'ad000000-0000-7000-8000-0000000000b1', '88990011', now());
INSERT INTO driver_assignments (tenant_id, driver_id, unit_id, started_at) VALUES
 ('ad000000-0000-7000-8000-000000000001', 'ad000000-0000-7000-8000-0000000000d1', 'ad000000-0000-7000-8000-0000000000c1', now() - interval '1 day');
SET LOCAL ROLE gps_app;
INSERT INTO driver_push_devices (tenant_id, driver_id, endpoint, p256dh, auth) VALUES
 ('ad000000-0000-7000-8000-000000000001', 'ad000000-0000-7000-8000-0000000000d1', 'https://push.test/1', decode(repeat('04', 65), 'hex'), decode(repeat('01', 16), 'hex'));
SELECT pg_temp.expect_error($$SELECT * FROM driver_pushes$$, '42501', 'API дарааллыг уншихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM app.claim_driver_pushes(1)$$, '42501', 'API дарааллаас авахгүй');
SELECT pg_temp.tell(), pg_temp.tell();
RESET ROLE;
SELECT pg_temp.expect_true((SELECT count(*) = 1 AND bool_and(kind = 'message' AND wanted = 2 AND due_at = now() + interval '5 seconds') FROM driver_pushes), 'хоёр мессеж нэг мэдэгдэл');
SELECT pg_temp.expect_true(pg_temp.take() = 0, 'хугацаанаасаа өмнө авахгүй');
SELECT pg_temp.ripe();
SELECT pg_temp.take();
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM got) AND (SELECT endpoint = 'https://push.test/1' AND length(decode(p256dh, 'base64')) = 65 FROM got), 'авна');
SELECT pg_temp.tell();
SELECT pg_temp.done(true) AS r \gset
SELECT pg_temp.expect_true(:'r' = 'sent', 'илгээсэн');
SELECT pg_temp.expect_true((SELECT due_at = now() + interval '30 seconds' FROM driver_pushes), 'илгээх хооронд ирсэн нь дараа нь дахин');
SELECT pg_temp.done(true) AS r \gset
SELECT pg_temp.expect_true(:'r' = 'stale', 'хуучин түрээс');
SELECT pg_temp.ripe(); SELECT pg_temp.take();
SELECT pg_temp.done(false) AS r \gset
SELECT pg_temp.expect_true(:'r' = 'retry' AND (SELECT due_at = now() + interval '10 seconds' FROM driver_pushes), 'дахин оролдоно');
SELECT pg_temp.ripe(); SELECT pg_temp.take();
SELECT pg_temp.done(false, after => 90) AS r \gset
SELECT pg_temp.expect_true(:'r' = 'retry' AND (SELECT due_at = now() + interval '90 seconds' FROM driver_pushes), 'Retry-After');
UPDATE chat_threads SET driver_read_seq = last_seq WHERE tenant_id = 'ad000000-0000-7000-8000-000000000001';
SELECT pg_temp.ripe();
SELECT pg_temp.take();
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM got) AND (SELECT due_at IS NULL AND claim_id IS NULL FROM driver_pushes), 'уншсан бол илгээхгүй');
SELECT pg_temp.tell(); UPDATE driver_pushes SET expires_at = now(); SELECT pg_temp.ripe();
SELECT pg_temp.take();
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM got) AND (SELECT due_at IS NULL AND error = 'expired' FROM driver_pushes), 'хугацаа дууссан');
SELECT pg_temp.tell(); UPDATE driver_pushes SET attempts = 4; SELECT pg_temp.ripe(); SELECT pg_temp.take();
SELECT pg_temp.done(false) AS r \gset
SELECT pg_temp.expect_true(:'r' = 'failed' AND (SELECT due_at IS NULL FROM driver_pushes), '5 оролдлогын дараа болино');
INSERT INTO routes (tenant_id, unit_id, start_at, service_date) VALUES
 ('ad000000-0000-7000-8000-000000000001', 'ad000000-0000-7000-8000-0000000000c1', now() + interval '9 days', (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date + 9);
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM driver_pushes WHERE kind = 'route'), 'харагдахгүй өдрийн маршрут');
INSERT INTO routes (tenant_id, unit_id, start_at, service_date) VALUES
 ('ad000000-0000-7000-8000-000000000001', 'ad000000-0000-7000-8000-0000000000c1', now(), (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date);
SELECT pg_temp.expect_true((SELECT count(*) = 1 AND bool_and(due_at = now() + interval '30 seconds') FROM driver_pushes WHERE kind = 'route'), 'өнөөдрийн маршрут');
UPDATE routes SET plan_version = 1 WHERE tenant_id = 'ad000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_true((SELECT wanted = 1 FROM driver_pushes WHERE kind = 'route'), 'тооцоолол өөрчлөлт биш');
UPDATE routes SET version = 2 WHERE tenant_id = 'ad000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_true((SELECT wanted = 2 FROM driver_pushes WHERE kind = 'route'), 'зассан маршрут');
INSERT INTO orders (tenant_id, dropoff_address, status, route_id)
SELECT tenant_id, 'x', 'assigned', id FROM routes WHERE tenant_id = 'ad000000-0000-7000-8000-000000000001' AND service_date = (now() AT TIME ZONE 'Asia/Ulaanbaatar')::date;
UPDATE orders SET status = 'in_progress' WHERE tenant_id = 'ad000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_true((SELECT wanted = 2 FROM driver_pushes WHERE kind = 'route'), 'жолоочийн өөрийн үйлдэлд мэдэгдэхгүй');
UPDATE orders SET status = 'cancelled' WHERE tenant_id = 'ad000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_true((SELECT wanted = 3 FROM driver_pushes WHERE kind = 'route'), 'цуцалсан захиалга');
DELETE FROM orders WHERE tenant_id = 'ad000000-0000-7000-8000-000000000001';
DELETE FROM routes WHERE tenant_id = 'ad000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_true((SELECT wanted = 4 FROM driver_pushes WHERE kind = 'route'), 'устгасан маршрут; харагдахгүй өдрийнх тоологдохгүй');
SELECT pg_temp.ripe(); SELECT pg_temp.take();
SELECT pg_temp.done(false, gone => true) AS r \gset
SELECT pg_temp.expect_true(:'r' = 'failed' AND (SELECT count(*) = 0 FROM driver_push_devices) AND (SELECT count(*) = 0 FROM driver_pushes), 'байхгүй хаяг хасагдана');
SET LOCAL ROLE gps_app;
INSERT INTO driver_push_devices (tenant_id, driver_id, endpoint, p256dh, auth) VALUES
 ('ad000000-0000-7000-8000-000000000001', 'ad000000-0000-7000-8000-0000000000d1', 'https://push.test/1', decode(repeat('04', 65), 'hex'), decode(repeat('01', 16), 'hex'));
RESET ROLE;
SELECT set_config('app.tenant_id', 'ad000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM driver_push_devices), 'өөр байгууллагад харагдахгүй');
SELECT pg_temp.expect_error($$INSERT INTO driver_push_devices (tenant_id, driver_id, endpoint, p256dh, auth) VALUES
 ('ad000000-0000-7000-8000-000000000001', 'ad000000-0000-7000-8000-0000000000d1', 'https://push.test/2', decode(repeat('04', 65), 'hex'), decode(repeat('01', 16), 'hex'))$$, '42501', 'өөр байгууллагад бүртгэхгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', 'ad000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
UPDATE drivers SET app_activated_at = NULL WHERE id = 'ad000000-0000-7000-8000-0000000000d1';
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM driver_push_devices), 'эрх хаахад төхөөрөмж хасагдана');
RESET ROLE;
ROLLBACK;
