-- alerts (20261229000100): дүрэм/геозон → outbox, анхааруулга бичих функц, хүлээн авагч, хуваалт, эрх, tenant тусгаарлалт.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

INSERT INTO tenants (id, name, unit_limit) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'Анх A', 10), ('ba000000-0000-7000-8000-000000000001', 'Анх B', 10);
INSERT INTO unit_groups (id, tenant_id, parent_id, name) VALUES
  ('aa000000-0000-7000-8000-0000000000a1', 'aa000000-0000-7000-8000-000000000001', NULL, 'Эцэг'),
  ('aa000000-0000-7000-8000-0000000000a2', 'aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-0000000000a1', 'Дэд'),
  ('aa000000-0000-7000-8000-0000000000a3', 'aa000000-0000-7000-8000-000000000001', NULL, 'Бусад');
INSERT INTO units (id, tenant_id, name) VALUES
  ('aa000000-0000-7000-8000-000000000101', 'aa000000-0000-7000-8000-000000000001', 'Машин'),
  ('ba000000-0000-7000-8000-000000000101', 'ba000000-0000-7000-8000-000000000001', 'B машин');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-0000000000a2', 'aa000000-0000-7000-8000-000000000101');
INSERT INTO geofences (id, tenant_id, name, kind, geometry, radius_m) VALUES
  ('aa000000-0000-7000-8000-0000000000f1', 'aa000000-0000-7000-8000-000000000001', 'Гараж', 'circle',
   ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 100);
INSERT INTO geofence_groups (id, tenant_id, name) VALUES
  ('aa000000-0000-7000-8000-0000000000c1', 'aa000000-0000-7000-8000-000000000001', 'Гаражууд');
INSERT INTO roles (id, tenant_id, name) VALUES
  ('aa000000-0000-7000-8000-000000000201', 'aa000000-0000-7000-8000-000000000001', 'Хардаг'),
  ('aa000000-0000-7000-8000-000000000202', 'aa000000-0000-7000-8000-000000000001', 'Хардаггүй');
INSERT INTO role_permissions VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000201', 'positions.view'),
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000202', 'reports.view');
-- 1 бүгд; 2 эцэг бүлэг; 3 өөр бүлэг; 4 эрхгүй үүрэг; 5 идэвхгүй.
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access, status)
SELECT ('aa000000-0000-7000-8000-00000000030' || n)::uuid, 'aa000000-0000-7000-8000-000000000001', 'u' || n || '@anh.test',
       'U' || n, ('aa000000-0000-7000-8000-00000000020' || CASE n WHEN 4 THEN 2 ELSE 1 END)::uuid,
       CASE WHEN n IN (2, 3) THEN 'groups' ELSE 'all' END, CASE n WHEN 5 THEN 'disabled' ELSE 'active' END
  FROM generate_series(1, 5) n;
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000302', 'aa000000-0000-7000-8000-0000000000a1'),
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000303', 'aa000000-0000-7000-8000-0000000000a3');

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
-- Сүүлийн мессеж: '∅' — tombstone, 'алга' — мөргүй.
CREATE FUNCTION pg_temp.last(p_topic text, p_key text) RETURNS text
  LANGUAGE sql AS $$
  SELECT coalesce((SELECT coalesce(encode(payload, 'escape'), '∅') FROM outbox
                    WHERE topic = p_topic AND message_key = p_key ORDER BY id DESC LIMIT 1), 'алга')
$$;

-- ===== pb_text =====
SELECT pg_temp.expect_eq(app.pb_text(1, 'abc')::text, app.pb_string(1, 'abc')::text, 'pb_text = pb_string (богино)');
SELECT pg_temp.expect_eq(substr(app.pb_text(3, repeat('x', 20000)), 1, 4)::text, '\x1aa09c01', 'pb_text: 3 байт varint');

-- ===== gps_app: дүрэм, геозон → outbox =====
SELECT set_config('app.tenant_id', 'aa000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;

INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions, min_duration_s, cooldown_s, all_units) VALUES
  ('aa000000-0000-7000-8000-0000000000e1', 'aa000000-0000-7000-8000-000000000001', 'Rule1', 'warning', 'all',
   '[{"type":"geofence","state":"inside"}]', 0, 900, false);
INSERT INTO alert_rule_unit_groups VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-0000000000e1', 'aa000000-0000-7000-8000-0000000000a1');
INSERT INTO alert_rule_geofence_groups VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-0000000000e1', 'aa000000-0000-7000-8000-0000000000c1');
SELECT pg_temp.expect_eq(pg_temp.last('alert.rules', 'aa000000-0000-7000-8000-0000000000e1'), 'алга',
  'дүрмийн мессеж хувилбар бичигдтэл гарахгүй (завсрын төлөв)');
INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-0000000000e1', 1,
   'aa000000-0000-7000-8000-000000000301', '{}');
SELECT pg_temp.expect_eq((pg_temp.last('alert.rules', 'aa000000-0000-7000-8000-0000000000e1')
  LIKE '%Rule1%warning%Asia/Ulaanbaatar%"min_duration_s": 0%aa000000-0000-7000-8000-0000000000a1%')::text, 'true',
  'дүрэм: нэр, түвшин, цагийн бүс, хэлбэр, машины бүлэг');
INSERT INTO geofence_group_members (tenant_id, group_id, geofence_id) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-0000000000c1', 'aa000000-0000-7000-8000-0000000000f1');
SELECT pg_temp.expect_eq((pg_temp.last('alert.rules', 'aa000000-0000-7000-8000-0000000000e1')
  LIKE '%aa000000-0000-7000-8000-0000000000f1%')::text, 'true', 'геозоны бүлгийн гишүүн нэмэгдэхэд дүрэм дахин бичигдэнэ');
UPDATE geofences SET radius_m = 250 WHERE id = 'aa000000-0000-7000-8000-0000000000f1';
SELECT pg_temp.expect_eq((pg_temp.last('geofences', 'aa000000-0000-7000-8000-0000000000f1')
  LIKE '%"kind" : "circle"%106.9,47.9%"radius_m" : 250%')::text, 'true', 'геозон: хэлбэр');
DELETE FROM geofences WHERE id = 'aa000000-0000-7000-8000-0000000000f1';
SELECT pg_temp.expect_eq(pg_temp.last('geofences', 'aa000000-0000-7000-8000-0000000000f1'), '∅', 'устгасан геозон: tombstone');
SELECT pg_temp.expect_eq((pg_temp.last('alert.rules', 'aa000000-0000-7000-8000-0000000000e1')
  LIKE '%aa000000-0000-7000-8000-0000000000f1%')::text, 'false', 'устгасан геозон дүрмээс ч хасагдана');

-- ignition_disabled = 1 (талбар 4: tag 0x20)
UPDATE units SET ignition_sensor = 'none' WHERE id = 'aa000000-0000-7000-8000-000000000101';
SELECT pg_temp.expect_eq((SELECT right(payload::text, 4) FROM outbox WHERE topic = 'unit.groups'
   AND message_key = 'aa000000-0000-7000-8000-000000000101' ORDER BY id DESC LIMIT 1), '2001', 'мэдрэгчгүй машин');
INSERT INTO units (id, tenant_id, name, ignition_sensor) VALUES
  ('aa000000-0000-7000-8000-000000000102', 'aa000000-0000-7000-8000-000000000001', 'Мэдрэгчгүй', 'none');
SELECT pg_temp.expect_eq((pg_temp.last('unit.groups', 'aa000000-0000-7000-8000-000000000102') IN ('алга', '∅'))::text,
  'false', 'мэдрэгчгүй, бүлэггүй шинэ машин ч мөртэй');

SELECT pg_temp.expect_error($$INSERT INTO alerts (tenant_id, id, started_at, fired_at, rule_id, rule_version, rule_name,
    severity, unit_id, latitude, longitude, late) VALUES ('aa000000-0000-7000-8000-000000000001', gen_random_uuid(), now(),
    now(), 'aa000000-0000-7000-8000-0000000000e1', 1, 'x', 'info', 'aa000000-0000-7000-8000-000000000101', 0, 0, false)$$,
  '42501', 'апп анхааруулга өөрөө нэмэхгүй');
SELECT pg_temp.expect_error($$SELECT app.alert_recipients('aa000000-0000-7000-8000-000000000001',
  'aa000000-0000-7000-8000-000000000101')$$, '42501', 'апп sink-ийн функц дуудахгүй');

-- ===== gps_alert_sink =====
RESET ROLE;
CREATE FUNCTION pg_temp.put(p_id text, ended interval, speed real DEFAULT 90, version integer DEFAULT 1,
                            started timestamptz DEFAULT now()) RETURNS text
  LANGUAGE sql AS $$
  SELECT app.apply_alert_event('aa000000-0000-7000-8000-000000000001', ('aa000000-0000-7000-8000-0000000009' || p_id)::uuid,
    'aa000000-0000-7000-8000-0000000000e1', version, 'Rule1', 'warning', 'aa000000-0000-7000-8000-000000000101',
    started, started, started + ended, 47.9, 106.9, speed, false)
$$;
CREATE FUNCTION pg_temp.alert(p_id text) RETURNS text
  LANGUAGE sql AS $$
  SELECT coalesce((ended_at - started_at)::text, '-') || '|' || max_speed_kmh FROM alerts
   WHERE id = ('aa000000-0000-7000-8000-0000000009' || p_id)::uuid
$$;
GRANT EXECUTE ON FUNCTION pg_temp.put(text, interval, real, integer, timestamptz),
  pg_temp.expect_eq(text, text, text), pg_temp.expect_error(text, text, text) TO gps_alert_sink;
SET LOCAL ROLE gps_alert_sink;
SELECT pg_temp.expect_error('SELECT 1 FROM alerts', '42501', 'sink хүснэгтийг шууд уншихгүй');
SELECT pg_temp.expect_eq(pg_temp.put('01', NULL), 'created', 'эхэлсэн');
SELECT pg_temp.expect_eq(pg_temp.put('01', NULL), 'stale', 'эхэлсэн: давтагдсан');
SELECT pg_temp.expect_eq(pg_temp.put('01', interval '5 min', 110), 'ended', 'дууссан');
SELECT pg_temp.expect_eq(pg_temp.put('01', interval '5 min', 110), 'stale', 'дууссан: давтагдсан');
SELECT pg_temp.expect_eq(pg_temp.put('01', NULL), 'stale', 'эхэлсэн мессеж дууссаныг буцаахгүй');
SELECT pg_temp.expect_eq(pg_temp.put('02', interval '1 min'), 'created', 'дууссан нь түрүүлж ирсэн');
SELECT pg_temp.expect_eq(pg_temp.put('03', NULL), 'created', 'үргэлжилж буй');
SELECT pg_temp.expect_error($$SELECT pg_temp.put('04', NULL, 90, 7)$$, '23503', 'байхгүй хувилбар');
SELECT pg_temp.expect_error($$SELECT pg_temp.put('04', NULL, 90, 1, now() - interval '3 years')$$, '23514',
  'хадгалах хугацаанаас хуучин');
SELECT pg_temp.expect_eq((SELECT unit_name || '|' || array_to_string(ARRAY(SELECT right(x::text, 3) FROM unnest(user_ids) x), ',')
   FROM app.alert_recipients('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000101')),
  'Машин|301,302', 'хүлээн авагч: бүгдийг хардаг, өвөг бүлгээр хардаг; бусад нь үгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.alert_recipients('ba000000-0000-7000-8000-000000000001',
  'aa000000-0000-7000-8000-000000000101')), '0', 'өөр tenant-ийн машин');
SELECT pg_temp.expect_eq(app.maintain_alert_partitions()::text, '0', 'хуваалт бүрэн, давтахад өөрчлөлтгүй');
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.alert('01'), '00:05:00|110', 'дууссан цаг, дээд хурд');

-- Хугацаа дууссан сар хоёр хүснэгтээс хамт арилна.
CREATE TABLE alerts_200001 PARTITION OF alerts FOR VALUES FROM ('2000-01-01Z') TO ('2000-02-01Z');
CREATE TABLE alert_actions_200001 PARTITION OF alert_actions FOR VALUES FROM ('2000-01-01Z') TO ('2000-02-01Z');
SELECT pg_temp.expect_eq(app.maintain_alert_partitions()::text || coalesce(to_regclass('alerts_200001')::text, '')
  || coalesce(to_regclass('alert_actions_200001')::text, ''), '2', 'хуучин хуваалт устсан');

-- ===== Байршилгүй ба устгасан машин =====
SELECT pg_temp.expect_eq(app.apply_alert_event('aa000000-0000-7000-8000-000000000001', gen_random_uuid(),
  'aa000000-0000-7000-8000-0000000000e1', 1, 'SOS', 'critical', 'aa000000-0000-7000-8000-000000000101',
  now(), now(), NULL, NULL, NULL, NULL, false), 'created', 'байршилгүй анхааруулга');
SELECT pg_temp.expect_error($$SELECT app.apply_alert_event('aa000000-0000-7000-8000-000000000001', gen_random_uuid(),
  'aa000000-0000-7000-8000-0000000000e1', 1, 'SOS', 'critical', 'aa000000-0000-7000-8000-000000000101',
  now(), now(), NULL, 47.9, NULL, NULL, false)$$, '23514', 'өргөрөг, уртраг хамт');
UPDATE units SET status = 'deleted', deleted_at = now() WHERE id = 'aa000000-0000-7000-8000-000000000102';
SELECT pg_temp.expect_eq(app.apply_alert_event('aa000000-0000-7000-8000-000000000001', gen_random_uuid(),
  'aa000000-0000-7000-8000-0000000000e1', 1, 'Холболт', 'warning', 'aa000000-0000-7000-8000-000000000102',
  now(), now(), NULL, 47.9, 106.9, NULL, false), 'stale', 'устгасан машинд анхааруулга үүсэхгүй');

-- ===== Мэдрэгчийн утга =====
CREATE FUNCTION pg_temp.sensed(ended interval, v numeric) RETURNS text
  LANGUAGE sql AS $$
  SELECT app.apply_alert_event('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000977',
    'aa000000-0000-7000-8000-0000000000e1', 1, 'Хүчдэл', 'warning', 'aa000000-0000-7000-8000-000000000101',
    now(), now(), now() + ended, 47.9, 106.9, NULL, false,
    jsonb_build_array(jsonb_build_object('name', 'Хүчдэл', 'op', 'below', 'limit', 22, 'value', v)))
$$;
SELECT pg_temp.expect_eq(pg_temp.sensed(NULL, 21.4), 'created', 'мэдрэгчийн утгатай анхааруулга');
SELECT pg_temp.expect_eq(pg_temp.sensed(interval '1 minute', 19.8), 'ended', 'дуусахад хамгийн муу утга');
SELECT pg_temp.expect_eq(pg_temp.sensed(interval '1 minute', 19.8), 'stale', 'давтагдсан');
SELECT pg_temp.expect_eq(pg_temp.sensed(NULL, 21.4), 'stale', 'эхэлснийх нь хожуу давтагдсан');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT sensors->0->>'value' FROM alerts WHERE id = 'aa000000-0000-7000-8000-000000000977'), '19.8',
  'хожуу давталт утгыг солихгүй');

-- ===== Дүрмийн өөрийн текст =====
-- Local-д ачаалсан хаягийн өгөгдлөөс хамаарахгүй (хаягтай тохиолдол: addresses.sql).
DELETE FROM app.geo_areas;
UPDATE units SET plate_number = '1234УБА' WHERE id = 'aa000000-0000-7000-8000-000000000101';
UPDATE tenants SET timezone = 'Asia/Hovd' WHERE id = 'aa000000-0000-7000-8000-000000000001';
INSERT INTO geofences (tenant_id, name, kind, geometry, radius_m, width_m) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'Агуулах', 'circle', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 100, NULL),
  ('aa000000-0000-7000-8000-000000000001', 'Хот', 'circle', ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326), 9000, NULL),
  ('aa000000-0000-7000-8000-000000000001', 'Талбай', 'polygon', ST_SetSRID(ST_MakeEnvelope(107.5, 47.9, 107.6, 48.0), 4326), NULL, NULL),
  ('ba000000-0000-7000-8000-000000000001', 'B-ийн газар', 'circle', ST_SetSRID(ST_MakePoint(100, 45), 4326), 500, NULL);
CREATE FUNCTION pg_temp.place(lon double precision, lat double precision) RETURNS text LANGUAGE sql AS $$
  SELECT app.geofence_place('aa000000-0000-7000-8000-000000000001', lat, lon) $$;
SELECT pg_temp.expect_eq(pg_temp.place(106.9, 47.9), 'Агуулах', 'газар: давхацсанаас жижиг нь');
SELECT pg_temp.expect_eq(pg_temp.place(106.92, 47.9), 'Хот', 'газар: гаражийн гадна, хотын дотор');
SELECT pg_temp.expect_eq(pg_temp.place(107.55, 47.95), 'Талбай', 'газар: олон өнцөгт дотор');
SELECT pg_temp.expect_eq(pg_temp.place(107.603, 47.95), 'Талбай (200 м зайд)', 'газар: ойролцоо');
SELECT pg_temp.expect_eq(pg_temp.place(107.65, 47.95), 'Талбай (3.7 км зайд)', 'газар: км');
SELECT pg_temp.expect_eq(pg_temp.place(100, 45), 'тэмдэглээгүй газар', 'газар: хол; өөр байгууллагынхыг хэлэхгүй');
SELECT pg_temp.expect_eq(pg_temp.place(NULL, NULL), 'байршил тодорхойгүй', 'газар: байршилгүй');
SELECT pg_temp.expect_eq(app.alert_sensor_text(v::jsonb), want, 'мэдрэгч: ' || want) FROM (VALUES
  ('{"name":"Тэжээл","kind":"voltage","unit":"В","limit":22,"value":21.4}', 'Тэжээл: 21.4 В'),
  ('{"name":"Тэжээл","kind":"voltage","unit":"В","limit":22,"value":21.9961}', 'Тэжээл: 21.996 В'),
  ('{"name":"Т","kind":"custom","unit":"","limit":-5,"value":-7.123}', 'Т: −7.12'),
  ('{"name":"Хаалга","kind":"digital","unit":"","limit":0.5,"value":1}', 'Хаалга: тийм')) x (v, want);

CREATE FUNCTION pg_temp.told(tpl text, lat double precision DEFAULT 47.9, speed real DEFAULT 95.6, sensors jsonb DEFAULT NULL,
                             ended interval DEFAULT NULL, id uuid DEFAULT gen_random_uuid()) RETURNS text LANGUAGE plpgsql AS $$
DECLARE at CONSTANT timestamptz := date_trunc('day', now(), 'Asia/Hovd') - interval '3 hours';
BEGIN
  UPDATE alert_rules SET message = tpl WHERE alert_rules.id = 'aa000000-0000-7000-8000-0000000000e1';
  PERFORM app.apply_alert_event('aa000000-0000-7000-8000-000000000001', told.id, 'aa000000-0000-7000-8000-0000000000e1', 1,
    'Хурд {unit}', 'warning', 'aa000000-0000-7000-8000-000000000101', at - interval '65 min', at, at + ended, lat,
    CASE WHEN lat IS NOT NULL THEN 106.9 END, speed, false, sensors);
  RETURN coalesce((SELECT message FROM alerts WHERE alerts.id = told.id), '∅');
END $$;
SELECT pg_temp.expect_eq(pg_temp.told('{unit} ({plate}) {place} орчимд {speed} км/ц, {time}, {duration}'),
  'Машин (1234УБА) Агуулах орчимд 96 км/ц, 21:00, 1 цаг 5 мин', 'текст: байгууллагын цагаар');
SELECT pg_temp.expect_eq(pg_temp.told('{rule} | {sensor}', 47.9, NULL,
  '[{"name":"А","kind":"custom","unit":"В","limit":22,"value":21},{"name":"Б","kind":"digital","unit":"","limit":0.5,"value":0}]'),
  'Хурд {unit} | А: 21 В, Б: үгүй', 'утга доторх хувьсагчийг дахин орлуулахгүй');
SELECT pg_temp.expect_eq(pg_temp.told('{speed}/{sensor} {place} {foo} { }', NULL, NULL), '—/— байршил тодорхойгүй {foo} { }',
  'утгагүй, танихгүй хувьсагч');
SELECT pg_temp.expect_eq(pg_temp.told(NULL), '∅', 'өөрийн текстгүй дүрэм');
SELECT pg_temp.expect_eq(pg_temp.told('{sensor}', 47.9, NULL, '[{"name":"А","kind":"custom","limit":"x","value":"y"}]'), '∅',
  'бөглөх алдаа анхааруулгыг алдуулахгүй');
SELECT pg_temp.expect_eq(pg_temp.told('Эхний', id => 'aa000000-0000-7000-8000-000000000978'), 'Эхний', 'эхэлсэн');
SELECT pg_temp.expect_eq(pg_temp.told('Дараах', ended => interval '1 min', id => 'aa000000-0000-7000-8000-000000000978'), 'Эхний',
  'дуусахад, дүрмийн текстийг засахад хэвээр');
SELECT pg_temp.expect_error($$UPDATE alert_rules SET message = E'a\nb'$$, '23514', 'нэг мөр');
SET LOCAL ROLE gps_alert_sink;
SELECT pg_temp.expect_eq(app.alert_message('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000978',
  date_trunc('day', now(), 'Asia/Hovd') - interval '3 hours 65 min'), 'Эхний', 'sink текстийг авна');
SELECT pg_temp.expect_eq(app.alert_message('ba000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-000000000978',
  date_trunc('day', now(), 'Asia/Hovd') - interval '3 hours 65 min'), NULL, 'өөр байгууллагаар үгүй');
RESET ROLE;
SELECT pg_temp.expect_error($$SET LOCAL ROLE gps_app; SELECT app.alert_message(NULL, NULL, NULL)$$, '42501', 'апп дуудахгүй');
RESET ROLE;

-- ===== Дүрмийг унтраахад =====
SET LOCAL ROLE gps_app;
UPDATE alert_rules SET enabled = false, version = 2 WHERE id = 'aa000000-0000-7000-8000-0000000000e1';
INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-0000000000e1', 2,
   'aa000000-0000-7000-8000-000000000301', '{"enabled": false}');
SELECT pg_temp.expect_eq(pg_temp.last('alert.rules', 'aa000000-0000-7000-8000-0000000000e1'), '∅', 'унтраасан дүрэм: tombstone');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alerts WHERE ended_at IS NULL), '0', 'үргэлжилж буй анхааруулга хаагдана');
UPDATE alert_rules SET enabled = true, version = 3 WHERE id = 'aa000000-0000-7000-8000-0000000000e1';
INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule) VALUES
  ('aa000000-0000-7000-8000-000000000001', 'aa000000-0000-7000-8000-0000000000e1', 3,
   'aa000000-0000-7000-8000-000000000301', '{"enabled": true}');
-- талбар 12: tag 0x60
SELECT pg_temp.expect_eq((SELECT right(payload::text, 4) FROM outbox WHERE topic = 'alert.rules'
   AND message_key = 'aa000000-0000-7000-8000-0000000000e1' ORDER BY id DESC LIMIT 1), '6002', 'дахин асаасан: сүүлд унтраасан хувилбар');
SELECT pg_temp.expect_error($$INSERT INTO alert_actions (tenant_id, alert_id, alert_started_at, type, user_id)
  VALUES ('ba000000-0000-7000-8000-000000000001', gen_random_uuid(), now(), 'acknowledged',
          'aa000000-0000-7000-8000-000000000301')$$, '42501', 'A, B-ийн нэрээр үйлдэл бичихгүй');
SELECT pg_temp.expect_error('DELETE FROM alert_actions', '42501', 'түүхийг устгахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', 'ba000000-0000-7000-8000-000000000001', true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM alerts), '0', 'B, A-ийн анхааруулгыг харахгүй');

ROLLBACK;
\echo 'alerts: бүх шалгалт давлаа'
