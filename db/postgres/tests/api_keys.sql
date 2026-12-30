-- api_keys, захиалгын webhook (20270109000100): тусгаарлалт, цуцлалт, машины хүрээ, API-ийн төлөв, webhook-ийн мөр.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES ('a1000000-0000-7000-8000-000000000001', 'Түлхүүр A', 10), ('a1000000-0000-7000-8000-000000000002', 'Түлхүүр B', 10);
INSERT INTO units (id, tenant_id, name, plate_number) VALUES ('a1000000-0000-7000-8000-0000000000d1', 'a1000000-0000-7000-8000-000000000001', 'Нэг', '1111УБА'), ('a1000000-0000-7000-8000-0000000000d2', 'a1000000-0000-7000-8000-000000000001', 'Хоёр', NULL), ('a1000000-0000-7000-8000-0000000000d3', 'a1000000-0000-7000-8000-000000000002', 'B', NULL);
INSERT INTO unit_groups (id, tenant_id, parent_id, name) VALUES ('a1000000-0000-7000-8000-000000000091', 'a1000000-0000-7000-8000-000000000001', NULL, 'Эцэг'), ('a1000000-0000-7000-8000-000000000092', 'a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-000000000091', 'Хүү');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-000000000092', 'a1000000-0000-7000-8000-0000000000d1');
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

SELECT set_config('app.tenant_id', 'a1000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
INSERT INTO api_keys (id, tenant_id, name, key_hash, key_hint, scopes, unit_access, expires_at) VALUES
  ('a1000000-0000-7000-8000-0000000000a1', 'a1000000-0000-7000-8000-000000000001', 'TMS', sha256('1'), 'aaaa', '{orders:read,orders:write}', 'all', NULL),
  ('a1000000-0000-7000-8000-0000000000a2', 'a1000000-0000-7000-8000-000000000001', 'Бүлэг', sha256('2'), 'bbbb', '{orders:read}', 'groups', NULL),
  ('a1000000-0000-7000-8000-0000000000a3', 'a1000000-0000-7000-8000-000000000001', 'Хуучин', sha256('3'), 'cccc', '{orders:read}', 'all', now() - interval '1 minute');
INSERT INTO api_key_groups VALUES ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000a2', 'a1000000-0000-7000-8000-000000000091');
SELECT pg_temp.expect_true((SELECT count(*) = 2 FROM app.visible_unit_ids('a1000000-0000-7000-8000-0000000000a1')), 'бүх машин');
SELECT pg_temp.expect_true((SELECT array_agg(unit_id) = ARRAY['a1000000-0000-7000-8000-0000000000d1'::uuid] FROM app.visible_unit_ids('a1000000-0000-7000-8000-0000000000a2')), 'бүлгийн (дэд бүлэгтэй) машин л');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.visible_unit_ids('a1000000-0000-7000-8000-0000000000a3')), 'хугацаа нь дууссан: юу ч харахгүй');
SAVEPOINT drivers;
INSERT INTO drivers (id, tenant_id, name, group_id) VALUES ('a1000000-0000-7000-8000-0000000000e1', 'a1000000-0000-7000-8000-000000000001', 'Бүлгийн', 'a1000000-0000-7000-8000-000000000092'), ('a1000000-0000-7000-8000-0000000000e2', 'a1000000-0000-7000-8000-000000000001', 'Бүлэггүй', NULL);
SELECT pg_temp.expect_true((SELECT count(*) = 2 FROM app.visible_driver_ids('a1000000-0000-7000-8000-0000000000a1')), 'бүх машины түлхүүр: бүх жолооч');
SELECT pg_temp.expect_true((SELECT array_agg(driver_id) = ARRAY['a1000000-0000-7000-8000-0000000000e1'::uuid] FROM app.visible_driver_ids('a1000000-0000-7000-8000-0000000000a2')), 'бүлгийн түлхүүр: (дэд) бүлгийн жолооч л');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.visible_driver_ids('a1000000-0000-7000-8000-0000000000a3')), 'хугацаа нь дууссан: жолооч харахгүй');
ROLLBACK TO SAVEPOINT drivers;
SELECT pg_temp.expect_error($$INSERT INTO api_keys (tenant_id, name, key_hash, key_hint, scopes) VALUES ('a1000000-0000-7000-8000-000000000001', 'TMS', sha256('9'), 'dddd', '{orders:read}')$$, '23505', 'нэр давхардахгүй');
SELECT pg_temp.expect_error($$INSERT INTO api_keys (tenant_id, name, key_hash, key_hint, scopes) VALUES ('a1000000-0000-7000-8000-000000000001', 'x', sha256('9'), 'dddd', '{users:manage}')$$, '23514', 'танихгүй scope');
SAVEPOINT read_scopes;
INSERT INTO api_keys (tenant_id, name, key_hash, key_hint, scopes) VALUES ('a1000000-0000-7000-8000-000000000001', 'Унших', sha256('r'), 'rrrr', '{units:read,states:read,tracks:read,trips:read,events:read,drivers:read,geofences:read,geofences:write}');
ROLLBACK TO SAVEPOINT read_scopes;
SELECT pg_temp.expect_error($$INSERT INTO api_keys (tenant_id, name, key_hash, key_hint, scopes) VALUES ('a1000000-0000-7000-8000-000000000001', 'x', sha256('9'), 'dddd', '{}')$$, '23514', 'scope-гүй');
SELECT pg_temp.expect_error($$INSERT INTO api_keys (tenant_id, name, key_hash, key_hint, scopes) VALUES ('a1000000-0000-7000-8000-000000000002', 'x', sha256('9'), 'dddd', '{orders:read}')$$, '42501', 'өөр байгууллагад');
SELECT pg_temp.expect_error($$DELETE FROM api_keys$$, '42501', 'түлхүүр устахгүй');
SELECT pg_temp.expect_error($$UPDATE api_keys SET created_at = now()$$, '42501', 'үүссэн цагийг засахгүй');

-- API-ийн төлөв: зөвхөн цуцална, замд гарсныг биш.
RESET ROLE;
INSERT INTO webhooks (tenant_id, id, name, url, secret_encrypted, events) VALUES
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000e1', 'Захиалга', 'https://x.test', decode(repeat('00', 40), 'hex'), '{order.status_changed,order.arrived,order.delivered}'),
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000e2', 'Хүргэсэн', 'https://y.test', decode(repeat('00', 40), 'hex'), '{order.delivered}'),
  ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000e3', 'Анхааруулга', 'https://z.test', decode(repeat('00', 40), 'hex'), DEFAULT),
  ('a1000000-0000-7000-8000-000000000002', 'a1000000-0000-7000-8000-0000000000e4', 'B', 'https://b.test', decode(repeat('00', 40), 'hex'), '{order.status_changed}');
INSERT INTO orders (id, tenant_id, external_id, customer, phone, dropoff_address, dropoff_location) VALUES
  ('a1000000-0000-7000-8000-0000000000b1', 'a1000000-0000-7000-8000-000000000001', 'T-1', 'Нууц Нэр', '99112233', 'Нууц хаяг', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326)), ('a1000000-0000-7000-8000-0000000000b2', 'a1000000-0000-7000-8000-000000000001', 'T-2', NULL, NULL, 'y', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326)), ('a1000000-0000-7000-8000-0000000000b3', 'a1000000-0000-7000-8000-000000000001', NULL, NULL, NULL, 'z', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326));
INSERT INTO routes (id, tenant_id, unit_id, service_date, start_at) VALUES ('a1000000-0000-7000-8000-0000000000c1', 'a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000d1', '2026-12-14', '2026-12-14T01:00Z');
INSERT INTO route_stops (id, tenant_id, route_id, position, address, location) VALUES ('a1000000-0000-7000-8000-0000000000c2', 'a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000c1', 1, 'x', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326));
INSERT INTO route_stop_orders VALUES ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000c1', 'a1000000-0000-7000-8000-0000000000c2', 'a1000000-0000-7000-8000-0000000000b1', 'dropoff'), ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000c1', 'a1000000-0000-7000-8000-0000000000c2', 'a1000000-0000-7000-8000-0000000000b2', 'dropoff');
CREATE FUNCTION pg_temp.api(p_id uuid, p_to text) RETURNS text LANGUAGE sql AS $$
  SELECT app.transition_order(p_id, 'a1000000-0000-7000-8000-0000000000a1', p_to, NULL, NULL, NULL, NULL, 'api') $$;
SET LOCAL ROLE gps_app;
SELECT app.assign_order('a1000000-0000-7000-8000-0000000000b1', 'a1000000-0000-7000-8000-0000000000c1', NULL, '{}'), app.assign_order('a1000000-0000-7000-8000-0000000000b2', 'a1000000-0000-7000-8000-0000000000c1', NULL, '{}');
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM app.visible_route_ids('a1000000-0000-7000-8000-0000000000a2')), 'бүлгийн машины маршрут');
SELECT pg_temp.expect_true(pg_temp.api('a1000000-0000-7000-8000-0000000000b1', 'delivered') = 'invalid', 'API хүргэсэн гэж тэмдэглэхгүй');
SELECT pg_temp.expect_true(pg_temp.api('a1000000-0000-7000-8000-0000000000b2', 'cancelled') = 'ok', 'API цуцална');
SELECT pg_temp.expect_true((SELECT api_key_id = 'a1000000-0000-7000-8000-0000000000a1' AND actor_id IS NULL AND source = 'api' FROM order_events WHERE order_id = 'a1000000-0000-7000-8000-0000000000b2' AND to_status = 'cancelled'), 'түлхүүр түүхэнд үлдэнэ');
SELECT app.transition_order('a1000000-0000-7000-8000-0000000000b1', NULL, 'in_progress', NULL, NULL, NULL, NULL, 'user');
SELECT pg_temp.expect_true(pg_temp.api('a1000000-0000-7000-8000-0000000000b1', 'cancelled') = 'invalid', 'замд гарсныг API цуцлахгүй');
SELECT pg_temp.expect_error($$INSERT INTO order_events (tenant_id, order_id, kind, source, api_key_id, actor_id, attempt) VALUES ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000b1', 'edited', 'user', 'a1000000-0000-7000-8000-0000000000a1', NULL, 1)$$, '23514', 'түлхүүртэй мөр API эхтэй');

-- Webhook-ийн мөр.
RESET ROLE;
UPDATE route_stops SET arrived_at = now(), arrived_source = 'gps' WHERE id = 'a1000000-0000-7000-8000-0000000000c2';
UPDATE route_stops SET arrived_at = now() - interval '1 minute' WHERE id = 'a1000000-0000-7000-8000-0000000000c2';
SET LOCAL ROLE gps_app;
SELECT app.transition_order('a1000000-0000-7000-8000-0000000000b1', NULL, 'delivered', NULL, NULL, NULL, now() - interval '1 hour', 'user');
SELECT pg_temp.expect_true((SELECT string_agg(event || ':' || (payload #>> '{order,status}') || ':' || (payload ->> 'late'), ' ' ORDER BY created_at)
  = 'order_status_changed:assigned:false order_status_changed:in_progress:false order_arrived:in_progress:false order_status_changed:delivered:true order_delivered:delivered:true'
  FROM alert_deliveries WHERE webhook_id = 'a1000000-0000-7000-8000-0000000000e1' AND payload #>> '{order,external_id}' = 'T-1'), 'дараалал, хоцорсон');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM alert_deliveries WHERE event = 'order_arrived' AND payload #>> '{order,external_id}' = 'T-2'), 'цуцалсан захиалгад очсон мэдээ алга');
SELECT pg_temp.expect_true((SELECT string_agg(event, ' ') = 'order_delivered' FROM alert_deliveries WHERE webhook_id = 'a1000000-0000-7000-8000-0000000000e2'), 'зөвхөн сонгосон үйл явдал');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM alert_deliveries WHERE webhook_id = 'a1000000-0000-7000-8000-0000000000e3'), 'анхааруулгын webhook-т захиалга ирэхгүй');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM alert_deliveries WHERE payload::text ~ 'Нууц|99112233'), 'хувь хүний мэдээлэл алга');
SELECT pg_temp.expect_true((SELECT payload #>> '{unit,plate_number}' = '1111УБА' AND payload ->> 'source' = 'device' AND payload ->> 'stop' = 'dropoff' FROM alert_deliveries WHERE event = 'order_arrived'), 'машин, эх сурвалж');
RESET ROLE;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM alert_deliveries WHERE webhook_id = 'a1000000-0000-7000-8000-0000000000e4'), 'өөр байгууллагад очихгүй');
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_true((SELECT count(*) = 1 FROM app.claim_notifications('webhook', 500) c WHERE c.target ->> 'webhook_id' = 'a1000000-0000-7000-8000-0000000000e2' AND c.event = 'order_delivered' AND c.items #>> '{0,payload,order,external_id}' = 'T-1'), 'илгээгч агуулгыг авна');
RESET ROLE;

-- Хэрэглээ: зөвхөн өөрийн байгууллагын түлхүүрт.
SET LOCAL ROLE gps_app;
INSERT INTO api_key_usage VALUES ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000a1', '2026-12-20', 200, 3);
SELECT pg_temp.expect_error($$INSERT INTO api_key_usage SELECT 'a1000000-0000-7000-8000-000000000002', 'a1000000-0000-7000-8000-0000000000a1', '2026-12-20', 200, 1$$, '42501', 'өөр байгууллагад хэрэглээ бичихгүй');
SELECT pg_temp.expect_error($$UPDATE api_key_usage SET day = '2026-12-21'$$, '42501', 'зөвхөн тоог нэмнэ');
RESET ROLE;
SELECT set_config('app.tenant_id', 'a1000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM api_key_usage), 'өөр байгууллагын хэрэглээ харагдахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', 'a1000000-0000-7000-8000-000000000001', true);

-- Уншилтын бүртгэл (ADR-0047): нэмнэ, засахгүй, устгахгүй; 1 жилээс хуучныг л notify устгана.
SET LOCAL ROLE gps_app;
INSERT INTO api_key_reads (tenant_id, api_key_id, day, kind, first_at, last_at, requests, records)
SELECT 'a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000a1', (now() - age)::date, 'states', now(), now(), 1, 1
  FROM (VALUES (interval '0'), (interval '360 days'), (interval '1 year 2 days'), (interval '2 years')) v(age);
SELECT pg_temp.expect_error($$INSERT INTO api_key_reads (tenant_id, api_key_id, day, kind, first_at, last_at, requests, records) VALUES ('a1000000-0000-7000-8000-000000000001', 'a1000000-0000-7000-8000-0000000000a1', now()::date, 'states', now(), now(), 1, 1)$$, '23505', 'хугацаагүй уншилт ч өдөрт нэг мөр');
SELECT pg_temp.expect_error($$INSERT INTO api_key_reads (tenant_id, api_key_id, day, kind, first_at, last_at, requests, records) VALUES ('a1000000-0000-7000-8000-000000000002', 'a1000000-0000-7000-8000-0000000000a1', now()::date, 'units', now(), now(), 1, 1)$$, '42501', 'өөр байгууллагад бичихгүй');
SELECT pg_temp.expect_error($$UPDATE api_key_reads SET kind = 'units'$$, '42501', 'юу уншсаныг засахгүй');
SELECT pg_temp.expect_error($$UPDATE api_key_reads SET data_from = now()::date$$, '42501', 'хугацааг засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM api_key_reads$$, '42501', 'апп устгахгүй');
SELECT pg_temp.expect_error($$SELECT app.purge_api_key_reads(10)$$, '42501', 'апп цэвэрлэгээг дуудахгүй');
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_error($$DELETE FROM api_key_reads$$, '42501', 'notify шууд устгахгүй');
SELECT pg_temp.expect_true(app.purge_api_key_reads(1) = 1, 'хэсэгчлэн');
SELECT pg_temp.expect_true(app.purge_api_key_reads(1000000) >= 1, 'үлдсэн нь');
SELECT pg_temp.expect_true(app.purge_api_key_reads(1000000) = 0, 'дахин дуудахад юу ч үгүй');
RESET ROLE;
SELECT pg_temp.expect_true((SELECT count(*) = 2 FROM api_key_reads WHERE api_key_id = 'a1000000-0000-7000-8000-0000000000a1'), 'жил болоогүй нь үлдэнэ');
SELECT set_config('app.tenant_id', 'a1000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM api_key_reads), 'өөр байгууллагынх харагдахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', 'a1000000-0000-7000-8000-000000000001', true);

-- Цуцлалт эцсийн; бүлэг устахад хүрээ хоосорно.
SET LOCAL ROLE gps_app;
UPDATE api_keys SET revoked_at = now() WHERE id = 'a1000000-0000-7000-8000-0000000000a1';
UPDATE api_keys SET revoked_at = NULL WHERE id = 'a1000000-0000-7000-8000-0000000000a1';
SELECT pg_temp.expect_true((SELECT revoked_at IS NOT NULL FROM api_keys WHERE id = 'a1000000-0000-7000-8000-0000000000a1'), 'цуцалсныг сэргээхгүй');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.visible_unit_ids('a1000000-0000-7000-8000-0000000000a1')), 'цуцалсан: юу ч харахгүй');
INSERT INTO api_keys (tenant_id, name, key_hash, key_hint, scopes) VALUES ('a1000000-0000-7000-8000-000000000001', 'TMS', sha256('4'), 'eeee', '{orders:read}');
RESET ROLE;
DELETE FROM unit_groups WHERE id = 'a1000000-0000-7000-8000-000000000092';
DELETE FROM unit_groups WHERE id = 'a1000000-0000-7000-8000-000000000091';
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.visible_unit_ids('a1000000-0000-7000-8000-0000000000a2')), 'бүлэг устсан: хүрээ нэмэгдэхгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', 'a1000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM api_keys), 'өөр байгууллагын түлхүүр харагдахгүй');
RESET ROLE;
ROLLBACK;
\echo 'NOTICE:  api_keys: тест давлаа'
