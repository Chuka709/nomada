-- Гэрээ зогссон төхөөрөмж, өгөгдөл татах багц (20270214000100): дараалал, түрээс, холбоос, тусгаарлалт.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;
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
CREATE FUNCTION pg_temp.expect_ok(sql text, label text) RETURNS void
  LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE sql;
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

INSERT INTO tenants (id, name, unit_limit, timezone) VALUES ('ee000000-0000-7000-8000-0000000000a1', 'Багц A', 10, 'Asia/Hovd'),
                                                            ('ee000000-0000-7000-8000-0000000000b1', 'Багц B', 10, 'Asia/Ulaanbaatar');
INSERT INTO roles (id, tenant_id, builtin, name) VALUES ('ee000000-0000-7000-8000-000000000011', 'ee000000-0000-7000-8000-0000000000a1', 'owner', 'Эзэн'),
  ('ee000000-0000-7000-8000-000000000012', 'ee000000-0000-7000-8000-0000000000a1', NULL, 'Менежер'),
  ('ee000000-0000-7000-8000-000000000013', 'ee000000-0000-7000-8000-0000000000b1', 'owner', 'Эзэн');
INSERT INTO users (id, tenant_id, email, display_name, role_id, status) VALUES
  ('ee000000-0000-7000-8000-000000000021', 'ee000000-0000-7000-8000-0000000000a1', 'boss@export.test', 'Эзэн А', 'ee000000-0000-7000-8000-000000000011', 'active'),
  ('ee000000-0000-7000-8000-000000000022', 'ee000000-0000-7000-8000-0000000000a1', 'man@export.test', 'Менежер', 'ee000000-0000-7000-8000-000000000012', 'active'),
  ('ee000000-0000-7000-8000-000000000023', 'ee000000-0000-7000-8000-0000000000b1', 'b@export.test', 'Эзэн Б', 'ee000000-0000-7000-8000-000000000013', 'active');
INSERT INTO units (id, tenant_id, name) VALUES ('ee000000-0000-7000-8000-000000000101', 'ee000000-0000-7000-8000-0000000000a1', 'Нэг'),
  ('ee000000-0000-7000-8000-000000000102', 'ee000000-0000-7000-8000-0000000000a1', 'Хоёр'),
  ('ee000000-0000-7000-8000-000000000103', 'ee000000-0000-7000-8000-0000000000b1', 'Бусдынх');
INSERT INTO devices (id, tenant_id, unit_id, device_identifier, protocol) VALUES
  ('ee000000-0000-7000-8000-000000000201', 'ee000000-0000-7000-8000-0000000000a1', 'ee000000-0000-7000-8000-000000000101', '350000000088801', 'teltonika'),
  ('ee000000-0000-7000-8000-000000000202', 'ee000000-0000-7000-8000-0000000000a1', 'ee000000-0000-7000-8000-000000000102', '350000000088802', 'teltonika'),
  ('ee000000-0000-7000-8000-000000000203', 'ee000000-0000-7000-8000-0000000000b1', 'ee000000-0000-7000-8000-000000000103', '350000000088803', 'teltonika');
UPDATE units SET status = 'suspended' WHERE id = 'ee000000-0000-7000-8000-000000000102';
INSERT INTO platform.staff (id, idp_subject, email, display_name, role) VALUES
  ('ee000000-0000-7000-8000-000000000301', 'ex-super', 'super@export.test', 'x', 'super_admin'),
  ('ee000000-0000-7000-8000-000000000302', 'ex-fin', 'fin@export.test', 'x', 'finance');

-- ---------- Гэрээ зогсох, сэргэх ----------
-- Сүүлийн бичлэгийн active талбар (0x28 0x01) нь version (0x30)-ийн өмнө.
CREATE FUNCTION pg_temp.active(p_key text) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN position('teltonika'::bytea || '\x280130'::bytea IN payload) > 0 THEN 'active' ELSE 'off' END
    FROM outbox WHERE topic = 'device.registry' AND message_key = p_key ORDER BY id DESC LIMIT 1 $$;
CREATE FUNCTION pg_temp.devices() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(pg_temp.active('35000000008880' || n), ' ' ORDER BY n) FROM generate_series(1, 3) n $$;
SELECT pg_temp.expect_eq(pg_temp.devices(), 'active off active', 'эхлэл');
SET LOCAL ROLE gps_platform;
SELECT platform.update_tenant('ee000000-0000-7000-8000-000000000301', 'ee000000-0000-7000-8000-0000000000a1', NULL, NULL, 'soft_blocked', 'төлбөр') \g /dev/null
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.devices(), 'active off active', 'төлбөрийн хаалтад өгөгдөл үргэлжилнэ');
SET LOCAL ROLE gps_platform;
SELECT platform.update_tenant('ee000000-0000-7000-8000-000000000301', 'ee000000-0000-7000-8000-0000000000a1', NULL, NULL, 'suspended', 'цуцалсан') \g /dev/null
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.devices(), 'off off active', 'гэрээ зогсоход зөвхөн өөрийн төхөөрөмж зогсоно');
UPDATE units SET status = 'active' WHERE id = 'ee000000-0000-7000-8000-000000000102';
SELECT pg_temp.expect_eq(pg_temp.devices(), 'off off active', 'зогссон үед машин идэвхжүүлэхэд төхөөрөмж нээгдэхгүй');
SET LOCAL ROLE gps_platform;
SELECT platform.update_tenant('ee000000-0000-7000-8000-000000000301', 'ee000000-0000-7000-8000-0000000000a1', NULL, NULL, 'active', 'буцаж ирсэн') \g /dev/null
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.devices(), 'active active active', 'сэргэхэд дахин нээгдэнэ');
UPDATE tenants SET status = 'suspended' WHERE id = 'ee000000-0000-7000-8000-0000000000a1';

-- Дахин тооцоход хасагдсан анхааруулга багцад орохгүй.
INSERT INTO alert_rules (id, tenant_id, name, severity, match, conditions, min_duration_s, cooldown_s, all_units) VALUES
  ('ee000000-0000-7000-8000-000000000501', 'ee000000-0000-7000-8000-0000000000a1', 'Х', 'info', 'all', '[{"type":"speed","over_kmh":80}]', 0, 0, true);
INSERT INTO alert_rule_versions (tenant_id, rule_id, version, changed_by, rule) VALUES
  ('ee000000-0000-7000-8000-0000000000a1', 'ee000000-0000-7000-8000-000000000501', 1, 'ee000000-0000-7000-8000-000000000021', '{}');
INSERT INTO alerts (tenant_id, id, started_at, fired_at, rule_id, rule_version, rule_name, severity, unit_id, latitude, longitude, late, superseded_at)
  SELECT 'ee000000-0000-7000-8000-0000000000a1', gen_random_uuid(), now(), now(), 'ee000000-0000-7000-8000-000000000501', 1, n, 'info',
         'ee000000-0000-7000-8000-000000000101', 47.9, 106.9, false, x
    FROM (VALUES ('Үлдсэн', NULL::timestamptz), ('Хасагдсан', now())) v (n, x);

-- ---------- Захиалга ----------
SELECT set_config('app.tenant_id', 'ee000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$SELECT app.request_data_export('ee000000-0000-7000-8000-000000000022')$$, '42501', 'эзэн биш');
SELECT pg_temp.expect_error($$SELECT app.request_data_export('ee000000-0000-7000-8000-000000000023')$$, '42501', 'өөр байгууллагын эзэн');
SELECT pg_temp.expect_ok($$SELECT app.request_data_export('ee000000-0000-7000-8000-000000000021')$$, 'гэрээ зогссон ч эзэн захиална');
SELECT pg_temp.expect_error($$SELECT app.request_data_export('ee000000-0000-7000-8000-000000000021')$$, '55000', 'нэг дор нэг багц');
SELECT pg_temp.expect_error($$INSERT INTO data_exports (tenant_id) VALUES ('ee000000-0000-7000-8000-0000000000a1')$$, '42501', 'апп шууд бичихгүй');
SELECT pg_temp.expect_error($$SELECT 1 FROM data_export_links$$, '42501', 'апп холбоосын хүснэгт уншихгүй');
SELECT pg_temp.expect_error($$SELECT app.queue_data_export('ee000000-0000-7000-8000-0000000000b1', NULL, true)$$, '42501', 'апп дотоод функц дуудахгүй');
SELECT pg_temp.expect_error($$SELECT * FROM app.claim_data_export()$$, '42501', 'апп дарааллаас авахгүй');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT string_agg(object_type || ' ' || action, ',') FROM audit_log WHERE tenant_id = 'ee000000-0000-7000-8000-0000000000a1' AND object_type = 'data_export'),
  'data_export create', 'захиалга бүртгэлд');

-- ---------- Түрээс ----------
UPDATE data_exports SET due_at = now() + interval '1 day' WHERE tenant_id::text NOT LIKE 'ee000000%' AND status = 'queued';
SET LOCAL ROLE gps_reports;
SELECT pg_temp.expect_error($$SELECT 1 FROM data_exports$$, '42501', 'reports хүснэгтэд шууд хүрэхгүй');
RESET ROLE;
CREATE TEMP TABLE job AS SELECT * FROM app.claim_data_export();
SELECT pg_temp.expect_eq((SELECT concat_ws('|', tenant_name, timezone, attempt) FROM job), 'Багц A|Asia/Hovd|1', 'авах');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_data_export()), '0', 'хоёр процесс нэгийг авахгүй');
SELECT pg_temp.expect_eq((SELECT string_agg(data ->> 'name', ',' ORDER BY r.id) FROM job, app.data_export_rows(tenant_id, job.id, 1, 'units', NULL, 10) r), 'Нэг,Хоёр', 'зөвхөн өөрийн машин');
SELECT pg_temp.expect_eq((SELECT string_agg(data ->> 'name', ',') FROM job, app.data_export_rows(tenant_id, job.id, 1, 'units', 'ee000000-0000-7000-8000-000000000101', 10)), 'Хоёр', 'дараагийн хуудас');
SELECT pg_temp.expect_ok(format('SELECT * FROM job, app.data_export_rows(tenant_id, job.id, 1, %L, NULL, 10)', s), 'хүснэгт ' || s)
  FROM unnest(ARRAY['devices', 'unit_documents', 'maintenance', 'maintenance_records', 'drivers', 'driver_assignments', 'places', 'geofences', 'orders', 'route_stops', 'alerts']) s;
SELECT pg_temp.expect_eq((SELECT string_agg(data ->> 'rule_name', ',') FROM job, app.data_export_rows(tenant_id, job.id, 1, 'alerts', NULL, 10)), 'Үлдсэн', 'хасагдсан анхааруулга орохгүй');
SELECT pg_temp.expect_error($$SELECT * FROM job, app.data_export_rows(tenant_id, job.id, 1, 'users', NULL, 10)$$, '22023', 'үл мэдэгдэх хүснэгт');
SELECT pg_temp.expect_error($$SELECT * FROM job, app.data_export_rows('ee000000-0000-7000-8000-0000000000b1', job.id, 1, 'units', NULL, 10)$$, '55000', 'өөр байгууллагаар уншихгүй');
SELECT pg_temp.expect_error($$SELECT * FROM job, app.data_export_rows(tenant_id, job.id, 0, 'units', NULL, 10)$$, '55000', 'хуучин түрээсээр уншихгүй');
SELECT app.add_data_export_file(tenant_id, id, 1, 'units', 'Машин.csv', '{k1}', 1, 2, 3) FROM job \g /dev/null
SELECT pg_temp.expect_eq((SELECT string_agg(s, ',') FROM job, app.data_export_slots(tenant_id, id, 1) s), 'units', 'үргэлжлүүлэх цэг');
SELECT pg_temp.expect_eq((SELECT app.finish_data_export(tenant_id, id, 1, 'release') FROM job), 'queued', 'унтрахад буцаана');
SELECT pg_temp.expect_eq((SELECT attempt::text FROM app.claim_data_export()), '2', 'шууд дахин авна');
SELECT pg_temp.expect_eq((SELECT app.data_export_progress(tenant_id, id, 1, 1)::text FROM job), 'false', 'хуучин процесс мэднэ');
SELECT pg_temp.expect_eq((SELECT app.finish_data_export(tenant_id, id, 1, 'done') FROM job), 'stale', 'хуучин процесс дуусгахгүй');
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT failures::text FROM data_exports e JOIN job USING (id)), '0', 'унтралт алдаа биш');
UPDATE data_exports SET lease_until = now() - interval '1 second', failures = 4 WHERE id = (SELECT id FROM job);
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.claim_data_export()), '0', 'тав дахь уналт');
SELECT pg_temp.expect_eq((SELECT status FROM data_exports e JOIN job USING (id)), 'failed', 'бүтэлгүйтсэн');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.stale_data_exports(1000) s JOIN job USING (id)), '1', 'бүтэлгүйтсэнийг цэвэрлэнэ');
SELECT app.clean_data_export(tenant_id, id) FROM job \g /dev/null
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM data_export_files f JOIN job ON job.id = f.export_id), '0', 'файлын бүртгэл арилсан');

-- ---------- Ажилтан илгээх, холбоос ----------
SET LOCAL ROLE gps_platform;
SELECT pg_temp.expect_error($$SELECT platform.send_data_export('ee000000-0000-7000-8000-000000000302', 'ee000000-0000-7000-8000-0000000000a1', 'хүсэлт')$$, '42501', 'санхүү илгээхгүй');
SELECT pg_temp.expect_error($$SELECT platform.send_data_export('ee000000-0000-7000-8000-000000000301', 'ee000000-0000-7000-8000-0000000000a1', '')$$, '22023', 'шалтгаан заавал');
SELECT pg_temp.expect_eq(platform.send_data_export('ee000000-0000-7000-8000-000000000301', 'ee000000-0000-7000-8000-0000000000a1', 'утсаар хүссэн'), 'preparing', 'бэлдэнэ');
SELECT pg_temp.expect_eq(platform.send_data_export('ee000000-0000-7000-8000-000000000301', 'ee000000-0000-7000-8000-0000000000a1', 'дахин'), 'preparing', 'давхар багц үүсэхгүй');
RESET ROLE;
CREATE TEMP TABLE job2 AS SELECT * FROM app.claim_data_export();
SELECT app.add_data_export_file(tenant_id, id, attempt, 'units', 'Машин.csv', '{k1}', 1, 200, 123) FROM job2 \g /dev/null
SELECT pg_temp.expect_eq((SELECT app.finish_data_export(tenant_id, id, attempt, 'done') FROM job2), 'done', 'бэлэн');
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_error($$SELECT 1 FROM data_export_links$$, '42501', 'notify хүснэгтэд шууд хүрэхгүй');
RESET ROLE;
CREATE TEMP TABLE mail AS SELECT * FROM app.claim_data_export_mails(100) WHERE email LIKE '%@export.test';
SELECT pg_temp.expect_eq((SELECT string_agg(concat_ws('|', email, organization, bytes), ' ') FROM mail), 'boss@export.test|Багц A|123', 'зөвхөн эзэнд');
SELECT pg_temp.expect_eq((SELECT app.arm_data_export_link(tenant_id, export_id, user_id, 0, sha256('x'))::text FROM mail), 'false', 'хуучин оролдлого token тавихгүй');
SELECT pg_temp.expect_eq((SELECT app.arm_data_export_link(tenant_id, export_id, user_id, 1, sha256('a'))::text FROM mail), 'true', 'token');
SELECT pg_temp.expect_eq((SELECT app.finish_data_export_mail(tenant_id, export_id, user_id, 1, true, false, NULL) FROM mail), 'sent', 'илгээсэн');
GRANT SELECT ON mail TO gps_app;
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT user_name || '|' || organization FROM app.data_export_link(sha256('a'))), 'Эзэн А|Багц A', 'холбоос нээгдэнэ');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.data_export_link(sha256('b'))), '0', 'буруу token');
RESET ROLE;
SELECT set_config('app.tenant_id', 'ee000000-0000-7000-8000-0000000000b1', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.data_export_link(sha256('a'))), '0', 'өөр байгууллагаар нээгдэхгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM data_exports), '0', 'бусдын багц харагдахгүй');
RESET ROLE;
SELECT set_config('app.tenant_id', 'ee000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SELECT pg_temp.expect_eq(platform.send_data_export('ee000000-0000-7000-8000-000000000301', 'ee000000-0000-7000-8000-0000000000a1', 'дахин илгээх'), 'sent', 'бэлэн багцыг дахин илгээнэ');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.data_export_link(sha256('a'))), '0', 'дахин илгээхэд өмнөх холбоос хүчингүй');
UPDATE data_export_links SET token_hash = sha256('c'), state = 'sent' WHERE tenant_id = 'ee000000-0000-7000-8000-0000000000a1';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.data_export_link(sha256('c'))), '1', 'шинэ холбоос');
UPDATE users SET role_id = 'ee000000-0000-7000-8000-000000000012' WHERE id = 'ee000000-0000-7000-8000-000000000021';
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.data_export_link(sha256('c'))), '0', 'эзэн биш болбол холбоос хүчингүй');
UPDATE users SET role_id = 'ee000000-0000-7000-8000-000000000011' WHERE id = 'ee000000-0000-7000-8000-000000000021';
UPDATE data_exports SET expires_at = now() - interval '1 minute' WHERE id = (SELECT id FROM job2);
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.data_export_link(sha256('c'))), '0', 'хугацаа дууссан');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM app.stale_data_exports(1000) s JOIN job2 USING (id)), '0', 'татаж буй файлыг шууд устгахгүй');
UPDATE data_exports SET expires_at = now() - interval '7 hours' WHERE id = (SELECT id FROM job2);
SELECT app.clean_data_export(tenant_id, id) FROM job2 \g /dev/null
SELECT pg_temp.expect_eq((SELECT status FROM data_exports e JOIN job2 USING (id)), 'expired', 'хугацаа дуусахад цэвэрлэнэ');
ROLLBACK;
