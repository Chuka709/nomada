-- report_runs (20270101000100): дараалал, ээлж, эрхийн шүүлт, түрээс, дахин оролдлого, цуцлалт, хугацаа, эрх.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

\set T '''ea000000-0000-7000-8000-000000000001'''
\set B '''eb000000-0000-7000-8000-000000000001'''
-- Local санд буй бусад tenant-ийн дараалал тестэд орохгүй.
DELETE FROM report_runs;
INSERT INTO tenants (id, name, unit_limit) VALUES (:T, 'Тайлан A', 10), (:B, 'Тайлан B', 10);
INSERT INTO units (id, tenant_id, name, plate_number, ignition_sensor) VALUES
  ('ea000000-0000-7000-8000-000000000101', :T, 'Б машин', '1234УБА', 'connected'),
  ('ea000000-0000-7000-8000-000000000102', :T, 'А машин', NULL, 'none'),
  ('eb000000-0000-7000-8000-000000000101', :B, 'B машин', NULL, 'connected');
INSERT INTO unit_groups (id, tenant_id, name, parent_id) VALUES
  ('ea000000-0000-7000-8000-0000000000a1', :T, 'Эцэг', NULL),
  ('ea000000-0000-7000-8000-0000000000a2', :T, 'Хүү', 'ea000000-0000-7000-8000-0000000000a1');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
  (:T, 'ea000000-0000-7000-8000-0000000000a2', 'ea000000-0000-7000-8000-000000000101');
INSERT INTO roles (id, tenant_id, name) VALUES
  ('ea000000-0000-7000-8000-000000000201', :T, 'Тайлан'), ('eb000000-0000-7000-8000-000000000201', :B, 'Тайлан');
INSERT INTO role_permissions VALUES
  (:T, 'ea000000-0000-7000-8000-000000000201', 'reports.view'), (:B, 'eb000000-0000-7000-8000-000000000201', 'reports.view');
-- 1 бүх машин; 2 эцэг бүлгээр (хүүгийн машиныг харна).
INSERT INTO users (id, tenant_id, email, display_name, role_id, unit_access) VALUES
  ('ea000000-0000-7000-8000-000000000301', :T, 'a1@rep.test', 'A1', 'ea000000-0000-7000-8000-000000000201', 'all'),
  ('ea000000-0000-7000-8000-000000000302', :T, 'a2@rep.test', 'A2', 'ea000000-0000-7000-8000-000000000201', 'groups'),
  ('eb000000-0000-7000-8000-000000000301', :B, 'b1@rep.test', 'B1', 'eb000000-0000-7000-8000-000000000201', 'all');
INSERT INTO user_unit_groups (tenant_id, user_id, group_id) VALUES
  (:T, 'ea000000-0000-7000-8000-000000000302', 'ea000000-0000-7000-8000-0000000000a1');

UPDATE users SET language = 'ru' WHERE tenant_id = :T;
UPDATE units SET stop_min_minutes = 12, stop_speed_kmh = 6 WHERE id = 'ea000000-0000-7000-8000-000000000101';

CREATE FUNCTION pg_temp.expect_eq(actual text, expected text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  IF actual IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'FAIL %: хүлээсэн %, гарсан %', label, expected, actual;
  END IF;
  RAISE NOTICE 'ok   %', label;
END $$;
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
-- A-гийн n дугаар тайлан: `ago` өмнө захиалсан, хэрэглэгч u, хоёр машин.
CREATE FUNCTION pg_temp.run(n integer, u integer DEFAULT 1, ago interval DEFAULT '0') RETURNS void
  LANGUAGE sql AS $$
  INSERT INTO report_runs (tenant_id, id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone, created_at)
  VALUES ('ea000000-0000-7000-8000-000000000001', ('ea000000-0000-7000-8000-00000000090' || n)::uuid,
          ('ea000000-0000-7000-8000-00000000030' || u)::uuid, '{trips}',
          '{ea000000-0000-7000-8000-000000000101,ea000000-0000-7000-8000-000000000102}', 'Бүх машин',
          '2026-12-01', '2026-12-02', 'Asia/Ulaanbaatar', now() - ago)
$$;
CREATE FUNCTION pg_temp.state(n integer) RETURNS text
  LANGUAGE sql AS $$
  SELECT concat_ws('/', status, attempts, error) FROM report_runs WHERE id = ('ea000000-0000-7000-8000-00000000090' || n)::uuid
$$;
CREATE FUNCTION pg_temp.claim() RETURNS text
  LANGUAGE sql AS $$
  SELECT coalesce((SELECT concat_ws('/', tenant_name, right(id::text, 1), attempt, units_hidden,
           (SELECT string_agg((x ->> 'name') || CASE WHEN (x ->> 'ignition')::boolean THEN '+' ELSE '-' END
             || CASE WHEN (x ->> 'stop_min', x ->> 'stop_speed') = ('5', '3') THEN '' ELSE format('(%s,%s)', x ->> 'stop_min', x ->> 'stop_speed') END, ',') FROM jsonb_array_elements(units) x))
           FROM app.claim_report_run()), '∅')
$$;

-- ---------- Авах, ээлж ----------
SELECT pg_temp.run(1, 1, '3 minutes'), pg_temp.run(2, 1, '2 minutes');
INSERT INTO report_runs (tenant_id, id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone) VALUES
  (:B, 'eb000000-0000-7000-8000-000000000909', 'eb000000-0000-7000-8000-000000000301', '{trips}',
   '{eb000000-0000-7000-8000-000000000101}', 'Бүх машин', '2026-12-01', '2026-12-01', 'Asia/Ulaanbaatar');
SELECT pg_temp.expect_eq(pg_temp.claim(), 'Тайлан A/1/1/0/А машин-,Б машин+(12,6)', 'эхний захиалга, машин нэрээр, асаалтын мэдрэгч');
SELECT pg_temp.expect_eq(pg_temp.claim(), 'Тайлан B/9/1/0/B машин+', 'A ажиллаж байхад A-гийн 2 дахь биш, B-гийнх');
SELECT pg_temp.expect_eq(pg_temp.claim(), '∅', 'байгууллага бүрд зэрэг нэг');

-- ---------- Явц, дуусгах ----------
SELECT pg_temp.expect_eq(app.report_progress(:T, 'ea000000-0000-7000-8000-000000000901', 1, 1)::text, 'true', 'явц');
SELECT pg_temp.expect_eq(app.report_progress(:T, 'ea000000-0000-7000-8000-000000000901', 2, 1)::text, 'false', 'өөр оролдлогынх биш');
SELECT pg_temp.expect_eq(app.finish_report_run(:T, 'ea000000-0000-7000-8000-000000000901', 1, '{"tables":[]}', '{k1}', NULL, false),
  'done', 'амжилттай');
SELECT pg_temp.expect_eq((SELECT units_done::text FROM report_runs WHERE id = 'ea000000-0000-7000-8000-000000000901'), '2', 'явц бүрэн');
SELECT pg_temp.expect_eq(app.finish_report_run(:T, 'ea000000-0000-7000-8000-000000000901', 1, '{}', '{}', NULL, false), 'stale', 'дахин дуусахгүй');
UPDATE report_runs SET status = 'cancelled' WHERE tenant_id = :B;

-- ---------- Түр саатал, дахин оролдлого ----------
SELECT pg_temp.expect_eq(pg_temp.claim(), 'Тайлан A/2/1/0/А машин-,Б машин+(12,6)', '2 дахь');
SELECT pg_temp.expect_eq(app.finish_report_run(:T, 'ea000000-0000-7000-8000-000000000902', 1, NULL, NULL, 'unavailable', true), 'queued', 'түр саатал');
SELECT pg_temp.expect_eq(pg_temp.claim(), '∅', 'шууд биш, завсарлаад');
UPDATE report_runs SET lease_until = now() - interval '1 second' WHERE status = 'queued';
SELECT pg_temp.expect_eq(pg_temp.claim(), 'Тайлан A/2/2/0/А машин-,Б машин+(12,6)', 'дахин оролдлого');
-- Процесс унасан: түрээс дуусмагц дахин авна, 3 дахь удаад бүтэлгүйтнэ.
UPDATE report_runs SET lease_until = now() - interval '1 second' WHERE status = 'running';
SELECT pg_temp.expect_eq(pg_temp.claim(), 'Тайлан A/2/3/0/А машин-,Б машин+(12,6)', 'унасан процессынх');
SELECT pg_temp.expect_eq(app.finish_report_run(:T, 'ea000000-0000-7000-8000-000000000902', 2, '{}', '{}', NULL, false), 'stale', 'хуучин процессын дүн');
UPDATE report_runs SET lease_until = now() - interval '1 second' WHERE status = 'running';
SELECT pg_temp.expect_eq(pg_temp.claim(), '∅', '3 оролдлого дууссан');
SELECT pg_temp.expect_eq(pg_temp.state(2), 'failed/3/crashed', 'crashed');

-- ---------- Эрх ----------
SELECT pg_temp.run(3, 2);
SELECT pg_temp.expect_eq(pg_temp.claim(), 'Тайлан A/3/1/1/Б машин+(12,6)', 'бүлгийн эрх: дэд бүлгийн машин, харагдахгүйг хассан');
SELECT app.finish_report_run(:T, 'ea000000-0000-7000-8000-000000000903', 1, NULL, NULL, 'internal', false);
SELECT pg_temp.expect_eq(pg_temp.state(3), 'failed/1/internal', 'байнгын алдаа дахин оролдохгүй');
SELECT pg_temp.run(4, 2), pg_temp.run(5, 1);
UPDATE users SET status = 'disabled' WHERE id = 'ea000000-0000-7000-8000-000000000302';
SELECT pg_temp.expect_eq(pg_temp.claim(), 'Тайлан A/5/1/0/А машин-,Б машин+(12,6)', 'идэвхгүй хэрэглэгчийнхийг алгасаад дараагийнх');
SELECT pg_temp.expect_eq(pg_temp.state(4), 'failed/0/no_access', 'no_access');
SELECT app.finish_report_run(:T, 'ea000000-0000-7000-8000-000000000905', 1, NULL, NULL, 'internal', false);
DELETE FROM role_permissions WHERE tenant_id = :T;
SELECT pg_temp.run(6, 1);
SELECT pg_temp.expect_eq(pg_temp.claim(), '∅', 'reports.view хасагдсан');
SELECT pg_temp.expect_eq(pg_temp.state(6), 'failed/0/no_access', 'эрхгүй');
INSERT INTO role_permissions VALUES (:T, 'ea000000-0000-7000-8000-000000000201', 'reports.view');
SELECT pg_temp.run(7, 1);
UPDATE tenants SET status = 'suspended' WHERE id = :T;
SELECT pg_temp.expect_eq(pg_temp.claim(), '∅', 'түдгэлзсэн байгууллага');
SELECT pg_temp.expect_eq((SELECT queued::text FROM app.report_backlog()), '0', 'хоцрогдолд ч тооцохгүй');
UPDATE tenants SET status = 'active' WHERE id = :T;

-- ---------- gps_app: RLS, цуцлах ----------
SELECT set_config('app.tenant_id', :T, true);
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM report_runs), '7', 'зөвхөн өөрийн tenant');
SELECT pg_temp.expect_error($$UPDATE report_runs SET result = '{}'$$, '42501', 'үр дүнг API бичихгүй');
SELECT pg_temp.expect_error($$DELETE FROM report_runs$$, '42501', 'API устгахгүй');
SELECT pg_temp.expect_error($$SELECT * FROM app.claim_report_run()$$, '42501', 'дарааллыг API авахгүй');
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.claim(), 'Тайлан A/7/1/0/А машин-,Б машин+(12,6)', '7 дахь');
SET LOCAL ROLE gps_app;
UPDATE report_runs SET status = 'cancelled', finished_at = now() WHERE status = 'running';
RESET ROLE;
SELECT pg_temp.expect_eq(app.report_progress(:T, 'ea000000-0000-7000-8000-000000000907', 1, 2)::text, 'false', 'цуцлагдсаныг процесс мэднэ');
SELECT pg_temp.expect_eq(app.finish_report_run(:T, 'ea000000-0000-7000-8000-000000000907', 1, '{}', '{}', NULL, false), 'stale', 'цуцлагдсан дуусахгүй');

-- ---------- Хугацаа ----------
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.expired_report_runs(10)), '0', '30 хоног болоогүй');
SELECT pg_temp.expect_eq(app.delete_report_run(:T, 'ea000000-0000-7000-8000-000000000901')::text, 'false', 'хугацаа нь болоогүйг устгахгүй');
UPDATE report_runs SET expires_at = now() WHERE id = 'ea000000-0000-7000-8000-000000000901';
SELECT pg_temp.expect_eq((SELECT object_keys::text FROM app.expired_report_runs(10)), '{k1}', 'дууссан');
SELECT pg_temp.expect_eq(app.delete_report_run(:T, 'ea000000-0000-7000-8000-000000000901')::text, 'true', 'устгана');

-- ---------- Эх өгөгдөл: геозон, анхааруулга, тохиргоо ----------
INSERT INTO geofences (id, tenant_id, name, kind, geometry, radius_m) VALUES
  ('ea000000-0000-7000-8000-0000000000f1', :T, 'Агуулах', 'circle', public.ST_SetSRID(public.ST_MakePoint(106.9, 47.9), 4326), 100),
  ('ea000000-0000-7000-8000-0000000000f2', :T, 'Гараж', 'circle', public.ST_SetSRID(public.ST_MakePoint(106.8, 47.9), 4326), 100),
  ('eb000000-0000-7000-8000-0000000000f1', :B, 'B геозон', 'circle', public.ST_SetSRID(public.ST_MakePoint(106.8, 47.9), 4326), 100);
INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions, min_duration_s, cooldown_s, all_units) VALUES
  ('ea000000-0000-7000-8000-000000000d01', :T, 'Хурд', 'warning', 'all', '[{"type":"speed","over_kmh":80}]', 0, 0, true);
INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule) VALUES
  (:T, 'ea000000-0000-7000-8000-000000000d01', 1, 'ea000000-0000-7000-8000-000000000301', '{}') ON CONFLICT DO NOTHING;
-- 1 хугацаанд; 2 төгсгөлийн мөчид (орохгүй); 3 өөр машин.
INSERT INTO alerts (tenant_id, id, started_at, fired_at, rule_id, rule_version, rule_name, severity, unit_id, latitude, longitude,
                    late, acknowledged_at, acknowledged_by)
SELECT :T, ('ea000000-0000-7000-8000-00000000e00' || n)::uuid, s, s, 'ea000000-0000-7000-8000-000000000d01', 1, 'Хурд ' || n, 'warning',
       u, 47.9, 106.9, false, CASE n WHEN 1 THEN s END, CASE n WHEN 1 THEN 'ea000000-0000-7000-8000-000000000301'::uuid END
  FROM (VALUES (1, timestamptz '2026-12-01 05:00Z', 'ea000000-0000-7000-8000-000000000101'::uuid),
               (2, timestamptz '2026-12-02 00:00Z', 'ea000000-0000-7000-8000-000000000101'::uuid),
               (3, timestamptz '2026-12-01 05:00Z', 'ea000000-0000-7000-8000-000000000102'::uuid)) v (n, s, u);
INSERT INTO unit_sensors (tenant_id, unit_id, name, kind, sources, calibrations, position)
SELECT :T, ('ea000000-0000-7000-8000-00000000010' || u)::uuid, n, 'custom', '[{"param": "a", "factor": 1}]', '[{"table": []}]', p
  FROM (VALUES (1, 'Хоёр', 2), (1, 'Нэг', 1), (2, 'Б-гийнх', 0)) v (u, n, p);
INSERT INTO drivers (id, tenant_id, name) VALUES
  ('ea000000-0000-7000-8000-000000000b01', :T, 'Бат'), ('ea000000-0000-7000-8000-000000000b02', :T, 'Дорж');
-- Бат 1-р машинд 05:00–06:00, одоо 2-р машинд (захиалагч 2-т харагдахгүй); Дорж 06:00-аас 1-р машинд.
INSERT INTO driver_assignments (tenant_id, driver_id, unit_id, started_at, ended_at, source) VALUES
  (:T, 'ea000000-0000-7000-8000-000000000b01', 'ea000000-0000-7000-8000-000000000101', '2026-12-01 05:00Z', '2026-12-01 06:00Z', 'manual'),
  (:T, 'ea000000-0000-7000-8000-000000000b01', 'ea000000-0000-7000-8000-000000000102', '2026-12-01 06:00Z', NULL, 'manual'),
  (:T, 'ea000000-0000-7000-8000-000000000b02', 'ea000000-0000-7000-8000-000000000101', '2026-12-01 06:00Z', NULL, 'app');
INSERT INTO chat_threads (tenant_id, driver_id, last_seq, last_driver_seq, last_staff_seq, staff_read_seq) VALUES
  (:T, 'ea000000-0000-7000-8000-000000000b01', 3, 2, 3, 1), (:T, 'ea000000-0000-7000-8000-000000000b02', 1, 1, 0, 1);
INSERT INTO chat_messages (tenant_id, driver_id, seq, id, sender, author_id, body, written_at, received_at)
SELECT :T, ('ea000000-0000-7000-8000-000000000b0' || d)::uuid, q, gen_random_uuid(), w, a::uuid, b, t, t
  FROM (VALUES (1, 1, 'driver', NULL, 'б1', timestamptz '2026-12-01 05:10Z'), (1, 2, 'driver', NULL, 'б2', '2026-12-01 05:20Z'),
               (1, 3, 'staff', 'ea000000-0000-7000-8000-000000000301', 'өөр машинд', '2026-12-01 07:00Z'),
               (2, 1, 'driver', NULL, 'д1', '2026-12-01 08:00Z')) v (d, q, w, a, b, t);
SELECT pg_temp.run(8, 1);
UPDATE report_runs SET options = '{"speed_limit_kmh": 90, "geofence_ids": ["ea000000-0000-7000-8000-0000000000f2", "eb000000-0000-7000-8000-0000000000f1"]}',
  unit_ids = '{ea000000-0000-7000-8000-000000000101}' WHERE id = 'ea000000-0000-7000-8000-000000000908';
\set R '''ea000000-0000-7000-8000-000000000908'''
CREATE FUNCTION pg_temp.zones(attempt integer) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(name || (geometry ->> 'type'), ',') FROM app.report_geofences('ea000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-000000000908', attempt) $$;
CREATE FUNCTION pg_temp.events(n integer) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(rule_name || '/' || coalesce(acknowledged_by, '-'), ',') FROM app.report_alerts('ea000000-0000-7000-8000-000000000001',
    'ea000000-0000-7000-8000-000000000908', 1, ('ea000000-0000-7000-8000-00000000010' || n)::uuid, '2026-12-01Z', '2026-12-02Z', 10) $$;
CREATE FUNCTION pg_temp.sensors(n integer, attempt integer, t uuid DEFAULT 'ea000000-0000-7000-8000-000000000001') RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(name, ',') FROM app.report_sensors(t, 'ea000000-0000-7000-8000-000000000908', attempt, ('ea000000-0000-7000-8000-00000000010' || n)::uuid) $$;
CREATE FUNCTION pg_temp.assignments(n integer, attempt integer, till timestamptz DEFAULT '2026-12-02Z') RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(driver || right(driver_id::text, 1) || '/' || source, ',') FROM app.report_shifts('ea000000-0000-7000-8000-000000000001',
    'ea000000-0000-7000-8000-000000000908', attempt, ('ea000000-0000-7000-8000-00000000010' || n)::uuid, '2026-12-01Z', till) $$;
CREATE FUNCTION pg_temp.chat(n integer, attempt integer) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(driver || '/' || body || '/' || seen, ',') FROM app.report_chat('ea000000-0000-7000-8000-000000000001',
    'ea000000-0000-7000-8000-000000000908', attempt, ('ea000000-0000-7000-8000-00000000010' || n)::uuid, '2026-12-01Z', '2026-12-02Z', 10) $$;
SELECT pg_temp.expect_eq(pg_temp.zones(0), NULL, 'эхлээгүй тайлангаар геозон уншихгүй');
SELECT pg_temp.expect_eq(pg_temp.claim(), 'Тайлан A/8/1/0/Б машин+(12,6)', '8 дахь');
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_eq(app.report_options(:T, :R, 1) ->> 'speed_limit_kmh', '90', 'тохиргоо');
SELECT pg_temp.expect_eq(app.report_language(:T, :R, 1), 'mn', 'languages функцгүй: сонгосон хэл үйлчлэхгүй');
RESET ROLE;
INSERT INTO platform.staff (id, idp_subject, email, display_name, role)
  VALUES ('ea000000-0000-7000-8000-0000000000f1', 'kc-rep-lang', 'rep-lang@staff.test', 'Rep', 'super_admin');
INSERT INTO tenant_flags (tenant_id, flag, enabled_by) VALUES (:T, 'languages', 'ea000000-0000-7000-8000-0000000000f1');
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_eq(app.report_language(:T, :R, 1), 'ru', 'захиалагчийн хэл');
SELECT pg_temp.expect_eq(app.report_measures(:T, :R, 1)::text, '{"volume": "l", "distance": "km"}', 'захиалагчийн нэгж');
SELECT pg_temp.expect_eq(app.report_measures(:T, :R, 2)::text, NULL, 'нэгж: өөр оролдлогынх биш');
SELECT pg_temp.expect_eq(app.report_language(:T, :R, 2), NULL, 'хэл: өөр оролдлогынх биш');
SELECT pg_temp.expect_eq(pg_temp.zones(1), 'ГаражPoint', 'сонгосон геозон, өөр tenant-ийнх орохгүй');
SELECT pg_temp.expect_eq(pg_temp.zones(2), NULL, 'өөр оролдлогынх биш');
SELECT pg_temp.expect_eq(pg_temp.events(1), 'Хурд 1/A1', 'хугацаан доторх анхааруулга, хүлээн авсан хүн');
SELECT pg_temp.expect_eq(pg_temp.events(2), NULL, 'тайланд ороогүй машиных биш');
SELECT pg_temp.expect_eq(pg_temp.sensors(1, 1), 'Нэг,Хоёр', 'машины мэдрэгч дарааллаараа');
SELECT pg_temp.expect_eq(concat(pg_temp.sensors(2, 1), pg_temp.sensors(1, 2), pg_temp.sensors(1, 1, 'eb000000-0000-7000-8000-000000000001')), '',
  'тайланд ороогүй машин, өөр оролдлого, өөр байгууллагынх биш');
SELECT pg_temp.expect_eq(pg_temp.assignments(1, 1), 'Бат1/manual,Дорж2/app', 'машины оноолт цагаараа');
SELECT pg_temp.expect_eq(pg_temp.assignments(1, 1, '2026-12-01 06:00Z'), 'Бат1/manual', 'хугацаанаас хойш эхэлсэн оноолт орохгүй');
SELECT pg_temp.expect_eq(pg_temp.chat(1, 1), 'Бат/б1/true,Бат/б2/false,Дорж/д1/true', 'энэ машинд явж байхдаа бичсэн мессеж');
SELECT pg_temp.expect_eq(concat(pg_temp.assignments(2, 1), pg_temp.assignments(1, 2), pg_temp.chat(2, 1), pg_temp.chat(1, 2)), '',
  'оноолт, чат: тайланд ороогүй машин, өөр оролдлогынх биш');
SELECT pg_temp.expect_error($$SELECT 1 FROM chat_messages$$, '42501', 'мессежийг шууд үзэхгүй');
RESET ROLE;
UPDATE report_runs SET created_by = 'ea000000-0000-7000-8000-000000000302' WHERE id = :R;
SELECT pg_temp.expect_eq(pg_temp.chat(1, 1), NULL, 'идэвхгүй хэрэглэгчид чат гарахгүй');
UPDATE users SET status = 'active' WHERE id = 'ea000000-0000-7000-8000-000000000302';
SELECT pg_temp.expect_eq(pg_temp.chat(1, 1), 'Дорж/д1/true', 'бүлгээр хязгаарлагдсан хүнд одоо харагдахгүй жолоочийн чат орохгүй');
UPDATE report_runs SET created_by = 'ea000000-0000-7000-8000-000000000301' WHERE id = :R;
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_error($$SELECT 1 FROM unit_sensors$$, '42501', 'мэдрэгчийг шууд үзэхгүй');
SELECT pg_temp.expect_error($$SELECT 1 FROM alerts$$, '42501', 'анхааруулгыг шууд үзэхгүй');
RESET ROLE;
UPDATE report_runs SET options = '{}' WHERE id = :R;
SELECT pg_temp.expect_eq(pg_temp.zones(1), 'АгуулахPoint,ГаражPoint', 'сонгоогүй бол байгууллагын бүгд');
SELECT app.finish_report_run(:T, :R, 1, NULL, NULL, 'internal', false);

-- ---------- gps_reports: зөвхөн функц ----------
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_eq(pg_temp.claim(), '∅', 'дуудаж чадна');
SELECT pg_temp.expect_error($$SELECT 1 FROM report_runs$$, '42501', 'хүснэгтийг шууд үзэхгүй');
SELECT pg_temp.expect_error($$SELECT 1 FROM units$$, '42501', 'машиныг шууд үзэхгүй');
RESET ROLE;
SELECT pg_temp.expect_error($$INSERT INTO report_runs (tenant_id, created_by, tables, unit_ids, scope_label, from_date, to_date, timezone)
  VALUES ('ea000000-0000-7000-8000-000000000001', 'ea000000-0000-7000-8000-000000000301', '{trips}',
          '{ea000000-0000-7000-8000-000000000101}', 'x', '2026-01-01', '2026-04-04', 'UTC')$$, '23514', '93 хоногоос урт');

DO $$ BEGIN RAISE NOTICE 'report_runs: бүх тест давлаа'; END $$;
ROLLBACK;
