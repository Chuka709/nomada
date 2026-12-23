-- delivery_proofs (20270108000100): хувилбар, аль хүргэлт, зай, засахгүй, файл, тусгаарлалт, тайлангийн эх өгөгдөл.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ('ac000000-0000-7000-8000-000000000001', 'Баталгаа A', 10, 'Asia/Ulaanbaatar'), ('ac000000-0000-7000-8000-000000000002', 'Баталгаа B', 10, 'Asia/Ulaanbaatar');
INSERT INTO units (id, tenant_id, name) VALUES ('ac000000-0000-7000-8000-0000000000d1', 'ac000000-0000-7000-8000-000000000001', 'A машин');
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
CREATE FUNCTION pg_temp.go(p_id uuid, p_to text, p_reason text DEFAULT NULL, p_note text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
  SELECT app.transition_order(p_id, NULL, p_to, p_reason, p_note, NULL, NULL, 'user') $$;
SELECT set_config('app.tenant_id', 'ac000000-0000-7000-8000-000000000001', true);

-- a2-ийн буулгах цэг маршрутын 500 м радиустай цэгт; a1 маршрутгүй (өгөгдмөл 200 м); a3-д байршилгүй.
INSERT INTO orders (id, tenant_id, dropoff_address, dropoff_location) VALUES
  ('ac000000-0000-7000-8000-0000000000a1', 'ac000000-0000-7000-8000-000000000001', 'x', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326)),
  ('ac000000-0000-7000-8000-0000000000a2', 'ac000000-0000-7000-8000-000000000001', 'y', ST_SetSRID(ST_MakePoint(106.8, 47.9), 4326)),
  ('ac000000-0000-7000-8000-0000000000a3', 'ac000000-0000-7000-8000-000000000001', 'z', NULL), ('ac000000-0000-7000-8000-0000000000a4', 'ac000000-0000-7000-8000-000000000001', 'w', NULL);
INSERT INTO routes (id, tenant_id, unit_id, service_date, start_at) VALUES ('ac000000-0000-7000-8000-0000000000b1', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000d1', '2026-12-14', '2026-12-14T01:00Z');
INSERT INTO route_stops (id, tenant_id, route_id, position, address, location, radius_m) VALUES
  ('ac000000-0000-7000-8000-0000000000c1', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000b1', 1, 'y', ST_SetSRID(ST_MakePoint(106.8, 47.9), 4326), 500),
  ('ac000000-0000-7000-8000-0000000000c2', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000b1', 2, 'w', ST_SetSRID(ST_MakePoint(106.7, 47.9), 4326), 200);
INSERT INTO route_stop_orders VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000b1', 'ac000000-0000-7000-8000-0000000000c1', 'ac000000-0000-7000-8000-0000000000a2', 'dropoff'), ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000b1', 'ac000000-0000-7000-8000-0000000000c2', 'ac000000-0000-7000-8000-0000000000a4', 'dropoff');
SELECT app.assign_order('ac000000-0000-7000-8000-0000000000a2', 'ac000000-0000-7000-8000-0000000000b1', NULL, '{}'), app.assign_order('ac000000-0000-7000-8000-0000000000a4', 'ac000000-0000-7000-8000-0000000000b1', NULL, '{}');

SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$INSERT INTO delivery_proofs (tenant_id, order_id, recipient) VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'Бат')$$, '55000', 'хүргээгүй захиалгад баталгаа орохгүй');
SELECT pg_temp.go('ac000000-0000-7000-8000-0000000000a1', 'delivered'), pg_temp.go('ac000000-0000-7000-8000-0000000000a2', 'delivered'), pg_temp.go('ac000000-0000-7000-8000-0000000000a3', 'delivered');
-- 0.01° уртраг ≈ 746 м.
INSERT INTO delivery_proofs (id, tenant_id, order_id, action_id, recipient, location, location_source, accuracy_m) VALUES
  ('ac000000-0000-7000-8000-0000000000e1', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'ac000000-0000-7000-8000-0000000000f1', 'Бат', ST_SetSRID(ST_MakePoint(106.91, 47.9), 4326), 'device', 12),
  ('ac000000-0000-7000-8000-0000000000e2', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a2', NULL, 'Дорж', ST_SetSRID(ST_MakePoint(106.805, 47.9), 4326), 'unit', NULL),
  ('ac000000-0000-7000-8000-0000000000e3', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a3', NULL, 'Туяа', ST_SetSRID(ST_MakePoint(106.8, 47.9), 4326), 'unit', NULL);
SELECT pg_temp.expect_true((SELECT version = 1 AND attempt = 1 AND radius_m = 200 AND distance_m BETWEEN 740 AND 755 FROM delivery_proofs WHERE id = 'ac000000-0000-7000-8000-0000000000e1'), 'зай, өгөгдмөл радиус');
SELECT pg_temp.expect_true((SELECT radius_m = 500 AND distance_m BETWEEN 370 AND 378 FROM delivery_proofs WHERE id = 'ac000000-0000-7000-8000-0000000000e2'), 'маршрутын цэгийн радиус');
SELECT pg_temp.expect_true((SELECT distance_m IS NULL FROM delivery_proofs WHERE id = 'ac000000-0000-7000-8000-0000000000e3'), 'байршилгүй хаягт зай хоосон');
SELECT pg_temp.expect_error($$INSERT INTO delivery_proofs (tenant_id, order_id, action_id) VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'ac000000-0000-7000-8000-0000000000f1')$$, '23505', 'нэг үйлдэл хоёр удаа орохгүй');
SELECT pg_temp.expect_error($$INSERT INTO delivery_proofs (tenant_id, order_id, version) VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 9)$$, '42501', 'хувилбарыг дуудагч тавихгүй');
SELECT pg_temp.expect_error($$UPDATE delivery_proofs SET recipient = 'x'$$, '42501', 'засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM delivery_proofs$$, '42501', 'устгахгүй');

-- Файл: хавсаргасныг устгахгүй, өөр захиалгынхыг хавсаргахгүй, 5 зураг, 1 гарын үсэг.
INSERT INTO order_files (id, tenant_id, order_id, content_type, size_bytes) VALUES
  ('ac000000-0000-7000-8000-000000000091', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'image/jpeg', 10), ('ac000000-0000-7000-8000-000000000092', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'image/png', 10), ('ac000000-0000-7000-8000-000000000093', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a2', 'image/png', 10);
INSERT INTO delivery_proof_files VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'ac000000-0000-7000-8000-0000000000e1', 'ac000000-0000-7000-8000-000000000091', 'photo', 1);
SELECT pg_temp.expect_error($$DELETE FROM order_files WHERE id = 'ac000000-0000-7000-8000-000000000091'$$, '23503', 'баталгаанд орсон файл устахгүй');
SELECT pg_temp.expect_error($$INSERT INTO delivery_proof_files VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'ac000000-0000-7000-8000-0000000000e1', 'ac000000-0000-7000-8000-000000000093', 'photo', 2)$$, '23503', 'өөр захиалгын файл');
SELECT pg_temp.expect_error($$INSERT INTO delivery_proof_files VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'ac000000-0000-7000-8000-0000000000e1', 'ac000000-0000-7000-8000-000000000092', 'photo', 6)$$, '23514', '6 дахь зураг');
SELECT pg_temp.expect_error($$INSERT INTO delivery_proof_files VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'ac000000-0000-7000-8000-0000000000e1', 'ac000000-0000-7000-8000-000000000092', 'signature', 2)$$, '23514', '2 дахь гарын үсэг');
SELECT pg_temp.expect_error($$DELETE FROM delivery_proof_files$$, '42501', 'хавсралтыг салгахгүй');

-- Залруулга, дахин хүргэлт.
INSERT INTO delivery_proofs (id, tenant_id, order_id, recipient) VALUES ('ac000000-0000-7000-8000-0000000000e4', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'Болд');
SELECT pg_temp.expect_true((SELECT a.version = 2 AND a.event_id = b.event_id FROM delivery_proofs a, delivery_proofs b WHERE a.id = 'ac000000-0000-7000-8000-0000000000e4' AND b.id = 'ac000000-0000-7000-8000-0000000000e1'), 'залруулга: ижил хүргэлтийн шинэ хувилбар');
SELECT pg_temp.go('ac000000-0000-7000-8000-0000000000a1', 'new', NULL, 'буруу'), pg_temp.go('ac000000-0000-7000-8000-0000000000a1', 'delivered');
INSERT INTO delivery_proofs (id, tenant_id, order_id, recipient) VALUES ('ac000000-0000-7000-8000-0000000000e5', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'Сараа');
SELECT pg_temp.expect_true((SELECT a.version = 3 AND a.event_id > b.event_id FROM delivery_proofs a, delivery_proofs b WHERE a.id = 'ac000000-0000-7000-8000-0000000000e5' AND b.id = 'ac000000-0000-7000-8000-0000000000e4'), 'дахин хүргэхэд шинэ хүргэлт');

RESET ROLE;
SELECT set_config('app.tenant_id', 'ac000000-0000-7000-8000-000000000002', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM delivery_proofs) AND (SELECT count(*) = 0 FROM order_files) AND (SELECT count(*) = 0 FROM delivery_proof_files), 'өөр байгууллагад харагдахгүй');
SELECT pg_temp.expect_error($$INSERT INTO order_files (tenant_id, order_id, content_type, size_bytes) VALUES ('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-0000000000a1', 'image/png', 1)$$, '42501', 'өөр байгууллагын захиалгад файл');
RESET ROLE;
SELECT set_config('app.tenant_id', 'ac000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$SELECT app.report_routes('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-000000000001', 1, 'ac000000-0000-7000-8000-0000000000d1')$$, '42501', 'gps_app тайлангийн функц дуудахгүй');
RESET ROLE;

-- Тайлан: a2 хүргэсэн, баталгаатай; a4 амжилтгүй болоод маршрутаас гарсан ч энд «амжилтгүй» хэвээр.
SELECT pg_temp.go('ac000000-0000-7000-8000-0000000000a4', 'failed', 'absent'), pg_temp.go('ac000000-0000-7000-8000-0000000000a4', 'new');
INSERT INTO roles (id, tenant_id, name) VALUES ('ac000000-0000-7000-8000-000000000061', 'ac000000-0000-7000-8000-000000000001', 'r');
INSERT INTO users (id, tenant_id, role_id, email, display_name) VALUES ('ac000000-0000-7000-8000-000000000062', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-000000000061', 'proof-a@test.local', 'A');
INSERT INTO report_runs (id, tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, status, attempts, started_at, lease_until) VALUES
  ('ac000000-0000-7000-8000-000000000071', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-000000000062', '{routes}', ARRAY['ac000000-0000-7000-8000-0000000000d1']::uuid[], 'x', '2026-12-14', '2026-12-14', 'Asia/Ulaanbaatar', 'running', 1, now(), now() + interval '1 minute'),
  ('ac000000-0000-7000-8000-000000000072', 'ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-000000000062', '{routes}', ARRAY['ac000000-0000-7000-8000-0000000000d1']::uuid[], 'x', '2026-12-15', '2026-12-15', 'Asia/Ulaanbaatar', 'running', 1, now(), now() + interval '1 minute');
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_true((SELECT count(*) = 1 AND bool_and(r ->> 'date' = '2026-12-14' AND r #>> '{stops,0,delivered}' = '1' AND r #>> '{stops,0,proofs}' = '1'
    AND r #>> '{stops,1,failed}' = '1' AND r #>> '{stops,1,open}' = '0' AND NOT (r ->> 'planned')::boolean) FROM app.report_routes('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-000000000071', 1, 'ac000000-0000-7000-8000-0000000000d1') r), 'маршрутын биелэлт');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.report_routes('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-000000000072', 1, 'ac000000-0000-7000-8000-0000000000d1')), 'өөр өдрийн тайланд орохгүй');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.report_routes('ac000000-0000-7000-8000-000000000001', 'ac000000-0000-7000-8000-000000000071', 2, 'ac000000-0000-7000-8000-0000000000d1')), 'хуучирсан оролдлого уншихгүй');
SELECT pg_temp.expect_true((SELECT count(*) = 0 FROM app.report_routes('ac000000-0000-7000-8000-000000000002', 'ac000000-0000-7000-8000-000000000071', 1, 'ac000000-0000-7000-8000-0000000000d1')), 'өөр байгууллага');
SELECT pg_temp.expect_error($$SELECT * FROM delivery_proofs$$, '42501', 'тайлан баталгааг шууд уншихгүй');
RESET ROLE;
ROLLBACK;
