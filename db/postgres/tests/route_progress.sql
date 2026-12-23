-- route_progress (20270107000100): хяналт эхлэх/дуусах, route.stops, ирсэн/явсан, ирэх цаг, нэг удаагийн мэдэгдэл, эрх.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ('ab000000-0000-7000-8000-000000000001', 'Явц A', 10, 'Asia/Ulaanbaatar');
INSERT INTO units (id, tenant_id, name) VALUES ('ab000000-0000-7000-8000-0000000000d1', 'ab000000-0000-7000-8000-000000000001', 'A машин');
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
CREATE FUNCTION pg_temp.go(p_id uuid, p_to text, p_reason text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT app.transition_order(p_id, NULL, p_to, p_reason, NULL, NULL, NULL, 'user') $$;
-- Local санд өмнөх маршрутын мессеж байж болно (transaction нь буцаагдана).
DELETE FROM outbox WHERE topic = 'route.stops';
-- Сүүлийн route.stops: 'tombstone' | 'stops' | null, шинэ мессежийн тоотой.
CREATE FUNCTION pg_temp.sent() RETURNS text LANGUAGE sql AS $$
  WITH d AS (DELETE FROM public.outbox WHERE topic = 'route.stops' RETURNING id, payload)
  SELECT count(*) || ' ' || coalesce((SELECT CASE WHEN payload IS NULL THEN 'tombstone' ELSE 'stops' END FROM d ORDER BY id DESC LIMIT 1), '-') FROM d $$;
CREATE FUNCTION pg_temp.route(p_id uuid) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN tracking THEN 'track' ELSE 'idle' END || CASE WHEN started_at IS NULL THEN '' ELSE ' started' END
      || CASE WHEN finished_at IS NULL THEN '' ELSE ' finished' END FROM public.routes WHERE id = p_id $$;
SELECT set_config('app.tenant_id', 'ab000000-0000-7000-8000-000000000001', true);

INSERT INTO orders (id, tenant_id, dropoff_address, dropoff_to) VALUES
  ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-000000000001', 'x', now() + interval '1 hour'), ('ab000000-0000-7000-8000-000000000002', 'ab000000-0000-7000-8000-000000000001', 'y', now() + interval '2 hours');
INSERT INTO routes (id, tenant_id, unit_id, service_date, start_at) VALUES
  ('ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000d1', current_date, now()), ('ab000000-0000-7000-8000-0000000000a2', 'ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000d1', current_date, now());
INSERT INTO route_stops (id, tenant_id, route_id, position, address, location) VALUES
  ('ab000000-0000-7000-8000-000000000051', 'ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 1, 'x', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326)),
  ('ab000000-0000-7000-8000-000000000052', 'ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 2, 'y', ST_SetSRID(ST_MakePoint(106.8, 47.9), 4326));
INSERT INTO route_stop_orders VALUES ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'ab000000-0000-7000-8000-000000000001', 'dropoff'), ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000052', 'ab000000-0000-7000-8000-000000000002', 'dropoff');
SELECT app.assign_order('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', NULL, '{}'), app.assign_order('ab000000-0000-7000-8000-000000000002', 'ab000000-0000-7000-8000-0000000000a1', NULL, '{}');
SELECT pg_temp.expect_true(pg_temp.route('ab000000-0000-7000-8000-0000000000a1') = 'idle', 'оноосон маршрут хянагдахгүй');
SELECT pg_temp.expect_true(pg_temp.sent() = '0 -', 'эхлээгүй маршрут stream рүү явахгүй');

SELECT pg_temp.go('ab000000-0000-7000-8000-000000000001', 'in_progress'), pg_temp.go('ab000000-0000-7000-8000-000000000002', 'in_progress');
SELECT pg_temp.expect_true(pg_temp.route('ab000000-0000-7000-8000-0000000000a1') = 'track started', 'замд гарахад хянана');
SELECT pg_temp.expect_true((SELECT position(convert_to('"lat" : 47.9', 'UTF8') IN payload) > 0 AND position(convert_to('"radius_m" : 200', 'UTF8') IN payload) > 0 AND message_key = 'ab000000-0000-7000-8000-0000000000a1'
  FROM outbox WHERE topic = 'route.stops'), 'цэгүүд нь мессежид');
SELECT pg_temp.expect_true(pg_temp.sent() = '1 stops', 'нэг л мессеж');
UPDATE route_stops SET radius_m = 300 WHERE id = 'ab000000-0000-7000-8000-000000000051';
SELECT pg_temp.expect_true(pg_temp.sent() = '1 stops', 'радиус солиход дахин');
UPDATE route_stops SET name = 'нэр' WHERE id = 'ab000000-0000-7000-8000-000000000051';
SELECT pg_temp.expect_true(pg_temp.sent() = '0 -', 'нэр солиход үгүй');

-- Ирсэн, явсан
SET LOCAL ROLE gps_route_sink;
SELECT pg_temp.expect_error($$SELECT 1 FROM public.route_stops$$, '42501', 'sink хүснэгт уншихгүй');
SELECT pg_temp.expect_error($$SELECT app.stop_tracking()$$, '42501', 'sink dispatch-ийн функц дуудахгүй');
SELECT pg_temp.expect_true(app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'departed', now()) = 'stale', 'ирээгүй цэгээс явахгүй');
SELECT pg_temp.expect_true(app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'arrived', now() - interval '20 min') = 'applied', 'ирсэн');
SELECT pg_temp.expect_true(app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'arrived', now() - interval '10 min') = 'stale', 'дараагийн орох нь ирсэн цагийг солихгүй');
SELECT pg_temp.expect_true(app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'arrived', now() - interval '25 min') = 'applied', 'хоцорч ирсэн бичлэг цагийг урагшлуулна');
SELECT pg_temp.expect_true(app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a2', 'ab000000-0000-7000-8000-000000000051', 'arrived', now()) = 'stale', 'өөр маршрутын цэг');
SELECT pg_temp.expect_true(app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'departed', now() - interval '30 min') = 'stale', 'ирэхээс өмнө явахгүй');
SELECT pg_temp.expect_true(app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'departed', now() - interval '5 min') = 'applied', 'явсан');
SELECT pg_temp.expect_error($$SELECT app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'x', now())$$, '22023', 'танигдаагүй төрөл');
RESET ROLE;
SELECT pg_temp.expect_true(pg_temp.sent() = '0 -', 'ирсэн/явсан бичихэд мессеж явахгүй');
UPDATE route_stops SET arrived_at = now(), arrived_source = 'user' WHERE id = 'ab000000-0000-7000-8000-000000000052';
SELECT pg_temp.expect_true(app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000052', 'arrived', now() - interval '1 hour') = 'stale', 'гараар тэмдэглэснийг GPS дарахгүй');
UPDATE route_stops SET arrived_at = NULL, arrived_source = NULL WHERE id = 'ab000000-0000-7000-8000-000000000052';
SELECT pg_temp.expect_error($$UPDATE route_stops SET arrived_at = NULL, arrived_source = NULL WHERE id = 'ab000000-0000-7000-8000-000000000051'$$, '23514', 'явсан цэг ирсэн цаггүй байхгүй');

-- Ирэх цаг
CREATE TEMP TABLE got (j jsonb);
GRANT ALL ON got TO gps_dispatch;
CREATE FUNCTION pg_temp.save(p_stop uuid, p_late boolean) RETURNS text LANGUAGE sql AS $$
  SELECT app.save_route_eta('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 1, NULL, now() + interval '3 hours', jsonb_build_array(jsonb_build_object(
    'id', p_stop, 'arrive_at', now() + interval '150 min', 'to', now() + interval '2 hours', 'late', p_late)), 47.9, 106.9) $$;
INSERT INTO webhooks (tenant_id, id, name, url, secret_encrypted)
VALUES ('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-000000000071', 'ERP', 'https://erp.example/hook', decode(repeat('ab', 40), 'hex'));
SET LOCAL ROLE gps_dispatch;
SELECT pg_temp.expect_error($$SELECT 1 FROM public.routes$$, '42501', 'dispatch хүснэгт уншихгүй');
SELECT pg_temp.expect_error($$SELECT app.apply_route_event('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 'ab000000-0000-7000-8000-000000000051', 'arrived', now())$$, '42501', 'dispatch sink-ийн функц дуудахгүй');
INSERT INTO got SELECT j FROM app.claim_route_etas(100, 60) j WHERE j->>'tenant_id' = 'ab000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_true((SELECT count(*) = 1 AND min(j->>'route_id') = 'ab000000-0000-7000-8000-0000000000a1' AND bool_and((j->>'factor')::numeric = 1.2) FROM got), 'зөвхөн явж буй маршрут');
SELECT pg_temp.expect_true((SELECT jsonb_array_length(j->'stops') = 2 AND (j#>>'{stops,0,open}')::boolean AND j#>>'{stops,0,arrived_at}' IS NOT NULL
  AND j#>>'{stops,1,to}' IS NOT NULL FROM got), 'цэг, цонх');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.claim_route_etas(100, 60) j WHERE j->>'tenant_id' = 'ab000000-0000-7000-8000-000000000001'), 'минутад нэг удаа');
SELECT pg_temp.expect_true(app.save_route_eta('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 99, NULL, now(), '[]', 47.9, 106.9) = 'stale', 'засварлагдсан маршрутын хуучин тооцоо');
SELECT pg_temp.expect_true(pg_temp.save('ab000000-0000-7000-8000-000000000052', false) = 'ok', 'цагтаа бол мэдэгдэхгүй');
SELECT pg_temp.expect_true(pg_temp.save('ab000000-0000-7000-8000-000000000052', true) = 'notified', 'хоцрохыг мэдэгдэнэ');
SELECT pg_temp.expect_true(pg_temp.save('ab000000-0000-7000-8000-000000000052', true) = 'ok', 'дахин мэдэгдэхгүй');
RESET ROLE;
SELECT pg_temp.expect_true((SELECT count(*) = 1 AND bool_and(rule_id IS NULL AND route_id = 'ab000000-0000-7000-8000-0000000000a1' AND severity = 'warning'
  AND rule_name LIKE 'Хоцрохоор байна: 2-р цэгт %') FROM alerts WHERE tenant_id = 'ab000000-0000-7000-8000-000000000001'), 'анхааруулгын төвд нэг мөр');
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM alert_deliveries d JOIN alerts a ON a.tenant_id = d.tenant_id AND a.id = d.alert_id
  WHERE d.webhook_id = 'ab000000-0000-7000-8000-000000000071' AND d.event = 'triggered' AND d.status = 'pending' AND a.route_id IS NOT NULL), 'дүрэмгүй мэдэгдэл ч гадаад сувагт очно');
SELECT pg_temp.expect_true((SELECT eta_arrive_at IS NOT NULL AND late_notified_at IS NOT NULL FROM route_stops WHERE id = 'ab000000-0000-7000-8000-000000000052')
  AND (SELECT eta_arrive_at IS NULL FROM route_stops WHERE id = 'ab000000-0000-7000-8000-000000000051'), 'ирсэн цэгт ирэх цаг байхгүй');
UPDATE routes SET late_notified_at = now() - interval '1 hour' WHERE id = 'ab000000-0000-7000-8000-0000000000a1';
SELECT pg_temp.expect_true(pg_temp.save('ab000000-0000-7000-8000-000000000052', true) = 'ok', 'цэг бүрийг нэг л удаа');
SELECT pg_temp.expect_true(app.save_route_eta('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000a1', 1, 'position', NULL, NULL, NULL, NULL) = 'ok', 'алдаа');
SELECT pg_temp.expect_true((SELECT eta_error = 'position' AND eta_at IS NOT NULL FROM routes WHERE id = 'ab000000-0000-7000-8000-0000000000a1')
  AND (SELECT eta_arrive_at IS NOT NULL FROM route_stops WHERE id = 'ab000000-0000-7000-8000-000000000052'), 'алдаанд сүүлийн тооцоо үлдэнэ');

-- Дуусах
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000001', 'delivered');
SELECT pg_temp.expect_true(pg_temp.route('ab000000-0000-7000-8000-0000000000a1') = 'track started', 'нэг нь хүргэгдсэн: үргэлжилнэ');
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000002', 'failed', 'absent');
SELECT pg_temp.expect_true(pg_temp.route('ab000000-0000-7000-8000-0000000000a1') = 'track started finished', 'бүгд дууссан ч явсан цагийг хүлээнэ');
SELECT pg_temp.expect_true(app.stop_tracking() >= 0 AND pg_temp.route('ab000000-0000-7000-8000-0000000000a1') = 'track started finished', '2 цаг болоогүй');
UPDATE routes SET finished_at = now() - interval '3 hours' WHERE id = 'ab000000-0000-7000-8000-0000000000a1';
SELECT pg_temp.sent();
SELECT pg_temp.expect_true(app.stop_tracking() >= 1 AND pg_temp.route('ab000000-0000-7000-8000-0000000000a1') = 'idle started finished', 'хяналт дуусна');
SELECT pg_temp.expect_true(pg_temp.sent() LIKE '% tombstone', 'tombstone');
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000001', 'new'), pg_temp.go('ab000000-0000-7000-8000-000000000001', 'in_progress');
SELECT pg_temp.expect_true(pg_temp.route('ab000000-0000-7000-8000-0000000000a1') = 'track started', 'буцаасан захиалга хяналтыг сэргээнэ');

-- Үржүүлэгч
SET LOCAL ROLE gps_dispatch;
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM (SELECT * FROM app.claim_drive_factor()) x), 'нэг машин');
SELECT app.save_drive_factor('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000d1', 1.35, 14);
SELECT pg_temp.expect_error($$SELECT app.save_drive_factor('ab000000-0000-7000-8000-000000000001', 'ab000000-0000-7000-8000-0000000000d1', 3, 14)$$, '23514', 'үржүүлэгчийн хязгаар');
SELECT pg_temp.expect_true((SELECT active >= 1 AND oldest_s >= 0 FROM app.dispatch_backlog()), 'хяналтын тоо');
RESET ROLE;

-- Маршрут устахад анхааруулга үлдэнэ
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000001', 'cancelled');
SELECT app.assign_order('ab000000-0000-7000-8000-000000000001', NULL, NULL, '{}');
DELETE FROM route_stop_orders WHERE route_id = 'ab000000-0000-7000-8000-0000000000a1';
SELECT pg_temp.go('ab000000-0000-7000-8000-000000000002', 'new');
SELECT pg_temp.sent();
DELETE FROM routes WHERE id = 'ab000000-0000-7000-8000-0000000000a1';
SELECT pg_temp.expect_true((SELECT count(*) = 1 AND bool_and(route_id IS NULL) FROM alerts WHERE tenant_id = 'ab000000-0000-7000-8000-000000000001'), 'анхааруулга үлдэнэ');
SELECT pg_temp.expect_true(pg_temp.sent() !~ 'stops', 'устсан маршрут stream-д үлдэхгүй');
DO $$ BEGIN RAISE NOTICE 'route_progress: бүх тест давлаа'; END $$;
ROLLBACK;
