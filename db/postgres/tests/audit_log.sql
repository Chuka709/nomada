-- Үйлдлийн бүртгэл (20270119000100): хэн, нэгтгэл, нууц утга, өөрчлөх боломжгүй, бүх хүснэгт хамрагдсан.
-- Нэг transaction, төгсгөлд ROLLBACK. Ажиллуулах: make db-check
\set ON_ERROR_STOP 1
BEGIN;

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

-- Апп бичдэг хүснэгт бүр бүртгэлтэй эсвэл яагаад үгүйг энд бичсэн байна. Шинэ хүснэгт нэмэхэд энэ тест унана.
SELECT pg_temp.expect_eq((
  SELECT string_agg(c.relname, ',' ORDER BY c.relname) FROM pg_class c
   WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition
     AND has_any_column_privilege('gps_app', c.oid, 'INSERT, UPDATE') AND NOT EXISTS (
       SELECT 1 FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid WHERE t.tgrelid = c.oid AND p.proname ~ '^tg_audit_(row|link|assignment|unit_sensor)$')
     AND c.relname <> ALL (ARRAY[
       'alerts', 'alert_actions', 'alert_deliveries', 'alert_rule_versions', 'alert_recomputes',  -- анхааруулгын өөрийн түүх
       'announcement_reads',  -- хэн аль зарлалыг уншсан
       'support_tickets', 'support_messages', 'support_mails',  -- дэмжлэгийн хүсэлт: өөрөө түүх
       'orders', 'order_events', 'order_counters', 'order_files', 'delivery_proofs', 'delivery_proof_files',  -- захиалгын түүх
       'driver_actions', 'driver_app_invites', 'driver_push_devices', 'user_push_devices', 'driver_pushes', 'driver_assignment_log',
       'chat_messages', 'chat_threads',
       'installation_devices', 'installation_events', 'installation_invites', 'installation_job_units', 'installation_photos',
       'place_photos', 'report_runs', 'route_stops', 'unit_document_files', 'unit_photos', 'unit_template_units', 'unit_drive_factors', 'outbox',    -- явц, тооцоо, файл
       'api_key_usage', 'api_key_reads',                                                                 -- тоолуур
       'user_sessions', 'user_devices', 'user_login_mails',                              -- нэвтэрсэн төхөөрөмж
       'user_notification_settings'])                                                   -- хүний өөрийнх нь мэдэгдэл
  ), NULL, 'бүх тохиргооны хүснэгт бүртгэлтэй');

INSERT INTO tenants (id, name, unit_limit) VALUES ('cb000000-0000-7000-8000-0000000000a1', 'AL', 10),
                                                  ('cb000000-0000-7000-8000-0000000000b1', 'AL өөр', 10);
CREATE FUNCTION pg_temp.log(p_type text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(concat_ws('|', actor_kind, actor_name, action, object_name, changes::text), E'\n' ORDER BY id)
    FROM audit_log WHERE tenant_id = 'cb000000-0000-7000-8000-0000000000a1' AND object_type = p_type $$;
SELECT pg_temp.expect_eq(pg_temp.log('tenant'),
  'system|create|AL|{"name": {"new": "AL"}, "status": {"new": "active"}, "timezone": {"new": "' ||
  (SELECT timezone FROM tenants WHERE id = 'cb000000-0000-7000-8000-0000000000a1') || '"}, "unit_limit": {"new": 10}}', 'эзэнгүй бичилт = систем');

SELECT set_config('app.tenant_id', 'cb000000-0000-7000-8000-0000000000a1', true),
       set_config('app.actor', '{"kind":"user","id":"cb000000-0000-7000-8000-0000000000c1","name":"Болд"}', true) \g /dev/null
SET LOCAL ROLE gps_app;
INSERT INTO roles (id, tenant_id, name) VALUES ('cb000000-0000-7000-8000-000000000001', 'cb000000-0000-7000-8000-0000000000a1', 'Ээлж');
INSERT INTO role_permissions VALUES ('cb000000-0000-7000-8000-0000000000a1', 'cb000000-0000-7000-8000-000000000001', 'positions.view'),
                                    ('cb000000-0000-7000-8000-0000000000a1', 'cb000000-0000-7000-8000-000000000001', 'history.view');
UPDATE roles SET name = 'Шөнийн ээлж' WHERE id = 'cb000000-0000-7000-8000-000000000001';
DELETE FROM role_permissions WHERE role_id = 'cb000000-0000-7000-8000-000000000001' AND permission = 'history.view';
SELECT pg_temp.expect_eq(pg_temp.log('role'),
  'user|Болд|create|Шөнийн ээлж|{"name": {"new": "Шөнийн ээлж"}, "permissions": {"added": [{"id": "positions.view", "name": "positions.view"}], "removed": []}}',
  'нэг transaction = нэг мөр, хасаад нэмсэн нь арилна');

-- Утас, нууцын утга орохгүй; хоосон өөрчлөлт мөр үүсгэхгүй.
INSERT INTO drivers (id, tenant_id, name, phone, licence_number) VALUES
  ('cb000000-0000-7000-8000-000000000002', 'cb000000-0000-7000-8000-0000000000a1', 'Дорж', '+97699112233', 'AB123456');
INSERT INTO driver_field_defs (tenant_id, key, label, type, position) VALUES ('cb000000-0000-7000-8000-0000000000a1', 'reg', 'Регистр', 'text', 1);
UPDATE drivers SET phone = '+97688776655', custom_fields = '{"reg": "УБ99112233"}' WHERE id = 'cb000000-0000-7000-8000-000000000002';
SELECT pg_temp.expect_eq((pg_temp.log('driver') ~ '99112233|88776655|AB123456')::text, 'false', 'утас, үнэмлэх хадгалагдахгүй');
SELECT pg_temp.expect_eq((pg_temp.log('driver') ~ '"phone": \{"changed": true\}')::text, 'true', 'утас солигдсон нь харагдана');
SELECT pg_temp.expect_eq((pg_temp.log('driver') ~ '"custom_fields.Регистр": \{"changed": true\}')::text, 'true', 'нэмэлт талбар нэрээрээ, утгагүй');
INSERT INTO unit_groups (id, tenant_id, name) VALUES ('cb000000-0000-7000-8000-000000000003', 'cb000000-0000-7000-8000-0000000000a1', 'Хойд');
INSERT INTO units (id, tenant_id, name) VALUES ('cb000000-0000-7000-8000-000000000004', 'cb000000-0000-7000-8000-0000000000a1', '1234 УБА');
INSERT INTO unit_group_members (tenant_id, group_id, unit_id) VALUES
  ('cb000000-0000-7000-8000-0000000000a1', 'cb000000-0000-7000-8000-000000000003', 'cb000000-0000-7000-8000-000000000004');
SELECT pg_temp.expect_eq((pg_temp.log('unit_group') ~ '"added": \[\{"id": "cb000000-0000-7000-8000-000000000004", "name": "1234 УБА"\}\]')::text,
  'true', 'бүлгийн машин нэрээрээ');

SELECT pg_temp.expect_error($$INSERT INTO audit_log (tenant_id, txid, actor_kind, action, object_type, object_id)
  VALUES ('cb000000-0000-7000-8000-0000000000a1', 1, 'user', 'create', 'x', 'x')$$, '42501', 'апп өөрөө бичихгүй');
SELECT pg_temp.expect_error($$UPDATE audit_log SET actor_name = 'x'$$, '42501', 'апп засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM audit_log$$, '42501', 'апп устгахгүй');
SELECT pg_temp.expect_error($$SELECT set_config('app.actor', '{}', true)$$, '42501', 'апп хэн болохоо өөрчлөхгүй');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM audit_log WHERE tenant_id = 'cb000000-0000-7000-8000-0000000000b1'), '0', 'өөр байгууллагынх харагдахгүй');
RESET ROLE;

-- Өмнөх transaction-ий мөрийг эзэн нь ч өөрчлөхгүй.
INSERT INTO audit_log (tenant_id, at, txid, actor_kind, action, object_type, object_id)
VALUES ('cb000000-0000-7000-8000-0000000000a1', now() - interval '1 day', 1, 'system', 'update', 'role', 'cb000000-0000-7000-8000-000000000001');
SELECT pg_temp.expect_error($$UPDATE audit_log SET actor_name = 'x' WHERE txid = 1 AND object_type = 'role'$$, '42501', 'засахгүй');
SELECT pg_temp.expect_error($$DELETE FROM audit_log WHERE txid = 1 AND object_type = 'role'$$, '42501', 'устгахгүй');
SELECT pg_temp.expect_error($$TRUNCATE audit_log$$, '42501', 'хоослохгүй');

-- Платформын ажилтан: app.actor-оос үл хамаарна, нэргүй.
CREATE FUNCTION pg_temp.as_platform() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  UPDATE tenants SET unit_limit = 20 WHERE id = 'cb000000-0000-7000-8000-0000000000b1' $$;
GRANT EXECUTE ON FUNCTION pg_temp.as_platform() TO gps_platform;
SET LOCAL ROLE gps_platform;
SELECT pg_temp.as_platform();
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM audit_log WHERE tenant_id = 'cb000000-0000-7000-8000-0000000000b1'), '1',
  'нэг transaction тул үүсгэсэн мөртөө нийлсэн');
INSERT INTO tenants (id, name, unit_limit) VALUES ('cb000000-0000-7000-8000-0000000000d1', 'AL 3', 10);
SELECT pg_temp.expect_eq((SELECT actor_kind FROM audit_log WHERE tenant_id = 'cb000000-0000-7000-8000-0000000000d1'), 'user', 'апп-ын хүн');
CREATE FUNCTION pg_temp.as_platform2() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$
  INSERT INTO tenants (id, name, unit_limit) VALUES ('cb000000-0000-7000-8000-0000000000e1', 'AL 4', 10) $$;
GRANT EXECUTE ON FUNCTION pg_temp.as_platform2() TO gps_platform;
SET LOCAL ROLE gps_platform;
SELECT pg_temp.as_platform2();
RESET ROLE;
SELECT pg_temp.expect_eq((SELECT concat_ws('|', actor_kind, actor_id, actor_name) FROM audit_log
  WHERE tenant_id = 'cb000000-0000-7000-8000-0000000000e1'), 'support', 'дэмжлэг нэргүй');

DELETE FROM roles WHERE id = 'cb000000-0000-7000-8000-000000000001';
SELECT pg_temp.expect_eq((SELECT action || '|' || object_name FROM audit_log WHERE object_type = 'role' AND at = now()
  AND tenant_id = 'cb000000-0000-7000-8000-0000000000a1'), 'delete|Шөнийн ээлж', 'устгал, дагаж устсан эрхүүдтэйгээ');

-- Татсан файл: апп зөвхөн энэ функцээр, зөвхөн татах үйлдлийг бичнэ.
SELECT set_config('app.tenant_id', 'cb000000-0000-7000-8000-0000000000a1', true) \g /dev/null
SET LOCAL ROLE gps_app;
SELECT app.audit_export('report', 'cb000000-0000-7000-8000-0000000000f1', 'Бүх машин', '{"format": "pdf"}') \g /dev/null
SELECT pg_temp.expect_eq(pg_temp.log('report'), 'user|Болд|export|Бүх машин|{"format": {"new": "pdf"}}', 'татсан тайлан');
SELECT pg_temp.expect_error($$SELECT app.audit_export('role', 'cb000000-0000-7000-8000-0000000000f1', 'x', '{}')$$, '22023', 'өөр төрлөөр хуурамч мөр бичихгүй');
SELECT pg_temp.expect_error($$SELECT app.audit_export('report', 'cb000000-0000-7000-8000-0000000000f1', 'x', '[]')$$, '22023', 'зөвхөн талбарууд');
SELECT pg_temp.expect_error($$SELECT app.audit_write('cb000000-0000-7000-8000-0000000000a1', 'report', 'x', 'x', 'export', '{}')$$, '42501', 'шууд бичихгүй');
RESET ROLE;

-- Хадгалах хугацаа: 1 жилээс хуучныг л, зөвхөн notify-ийн функцээр.
SELECT app.purge_audit_log(1000000) \g /dev/null
INSERT INTO audit_log (tenant_id, at, txid, actor_kind, action, object_type, object_id)
SELECT 'cb000000-0000-7000-8000-0000000000a1', now() - age, 1, 'system', 'update', 'old', n::text
  FROM (VALUES (1, interval '3 years'), (2, interval '1 year 2 days'), (3, interval '1 year 1 day'), (4, interval '1 year' - interval '1 hour')) v(n, age);
CREATE FUNCTION pg_temp.old_ids() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(object_id, ',' ORDER BY object_id) FROM audit_log WHERE object_type = 'old' $$;
SELECT count(*) AS others FROM audit_log WHERE object_type <> 'old' \gset
SELECT pg_temp.expect_error($$DELETE FROM audit_log WHERE object_type = 'old' AND object_id = '4'$$, '42501', 'жил болоогүйг эзэн нь ч устгахгүй');
SELECT pg_temp.expect_error($$UPDATE audit_log SET object_name = 'x' WHERE object_type = 'old'$$, '42501', 'хуучныг ч засахгүй');
SET LOCAL ROLE gps_app;
SELECT pg_temp.expect_error($$DELETE FROM audit_log$$, '42501', 'апп устгахгүй');
SELECT pg_temp.expect_error($$SELECT app.purge_audit_log(10)$$, '42501', 'апп цэвэрлэгээг дуудахгүй');
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_error($$DELETE FROM audit_log$$, '42501', 'notify шууд устгахгүй');
SELECT pg_temp.expect_eq(app.purge_audit_log(2)::text, '2', 'хэсэгчлэн');
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.old_ids(), '3,4', 'хамгийн хуучнаас нь');
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq(app.purge_audit_log(100)::text, '1', 'үлдсэн нь');
SELECT pg_temp.expect_eq(app.purge_audit_log(100)::text, '0', 'дахин дуудахад юу ч үгүй');
RESET ROLE;
SELECT pg_temp.expect_eq(pg_temp.old_ids(), '4', 'жил болоогүй нь үлдэнэ');
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM audit_log WHERE object_type <> 'old'), :'others', 'бусад мөр хэвээр');
SET LOCAL ROLE gps_notify_writer;
SELECT pg_temp.expect_eq((SELECT count(*)::text FROM (SELECT at FROM public.audit_log) x), '0', 'функцийн эзэн шинэ мөрийг харахгүй');
RESET ROLE;

-- ANALYZE хийгээгүй олон мөр: статистикгүй ч багц хурдан (өмнө нь квадрат төлөвлөгөө сонгож 10 секунд хэтэрдэг байсан).
INSERT INTO audit_log (tenant_id, at, txid, actor_kind, action, object_type, object_id)
SELECT 'cb000000-0000-7000-8000-0000000000a1', now() - interval '2 years' - g * interval '1 minute', 1, 'system', 'update', 'old', 'x' || g FROM generate_series(1, 12001) g;
SET LOCAL statement_timeout = '5s';
SET LOCAL ROLE gps_notify;
SELECT pg_temp.expect_eq(concat_ws(',', app.purge_audit_log(5000), app.purge_audit_log(5000), app.purge_audit_log(5000)), '5000,5000,2001', 'олон мөр багцаар');
RESET ROLE;

-- Нэг transaction-д олон мөр: өмнө нь хайлт квадрат байсан (10,000 мөр нэмж, устгахад 19 секунд).
SELECT set_config('app.actor', '{"kind":"user","id":"cb000000-0000-7000-8000-0000000000c1","name":"Болд"}', true) \g /dev/null
SET LOCAL statement_timeout = '8s';
INSERT INTO places (tenant_id, name, location)
SELECT 'cb000000-0000-7000-8000-0000000000a1', 'олон ' || g, ST_SetSRID(ST_MakePoint(106.9, 47.9), 4326) FROM generate_series(1, 10000) g;
UPDATE places SET name = name || '!' WHERE tenant_id = 'cb000000-0000-7000-8000-0000000000a1' AND name = 'олон 1';
SELECT pg_temp.expect_eq((SELECT count(*) || '|' || count(*) FILTER (WHERE actor_name = 'Болд' AND action = 'create') || '|' || max(object_name) FILTER (WHERE object_name LIKE '%!')
  FROM audit_log WHERE tenant_id = 'cb000000-0000-7000-8000-0000000000a1' AND object_type = 'place'), '10000|10000|олон 1!', 'олон мөр хурдан, засвар нь нийлсэн');
RESET statement_timeout;

DO $$ BEGIN RAISE NOTICE 'audit_log: бүх шалгалт давлаа'; END $$;
ROLLBACK;
